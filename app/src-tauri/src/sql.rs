// SQL 通道：界面与 agent 的读写都从这里过，事务护栏（不许手写 BEGIN/COMMIT）也在这里。
use rusqlite::types::{ToSql, Value as SqlValue, ValueRef as SqlValueRef};
use rusqlite::{params_from_iter, Connection};

use serde::Deserialize;
use serde_json::Value;


use std::sync::{Mutex, PoisonError};


/// 应用数据库：单连接 + 互斥锁（锁跨整个命令/事务，天然串行）。
pub(crate) struct Db {
    pub(crate) conn: Mutex<Connection>,
}

/// setup 阶段的打开结果；失败时把原因透传给前端（initError 界面可见），不让应用闪退。
pub(crate) type DbState = Result<Db, String>;

/// 事务语句（前端 repos 层构造）。
#[derive(Deserialize)]
pub(crate) struct Stmt {
    pub(crate) sql: String,
    #[serde(default)]
    pub(crate) params: Vec<Value>,
}

/// JSON 参数 → SQLite 动态绑定值：null→NULL，整数→INTEGER，小数→REAL，其余→TEXT。
fn to_sql_values(params: &[Value]) -> Vec<SqlValue> {
    params
        .iter()
        .map(|p| match p {
            Value::Null => SqlValue::Null,
            Value::Bool(b) => SqlValue::Integer(*b as i64),
            Value::Number(n) => match n.as_i64() {
                Some(i) => SqlValue::Integer(i),
                None => SqlValue::Real(n.as_f64().unwrap_or(0.0)),
            },
            Value::String(s) => SqlValue::Text(s.clone()),
            other => SqlValue::Text(other.to_string()),
        })
        .collect()
}

fn as_params(binds: &[SqlValue]) -> Vec<&dyn ToSql> {
    binds.iter().map(|v| v as &dyn ToSql).collect()
}

/// 拒绝裸事务控制语句：事务只能由 db_transaction 发起（防"事务套事务"复发的硬约束）。
fn check_no_tx_control(sql: &str) -> Result<(), String> {
    let word: String = sql
        .trim_start()
        .chars()
        .take_while(|c| c.is_alphabetic())
        .collect::<String>()
        .to_ascii_uppercase();
    if matches!(word.as_str(), "BEGIN" | "COMMIT" | "ROLLBACK" | "END") {
        return Err("事务控制语句不能单独执行：请通过 db_transaction 提交整组语句".to_string());
    }
    Ok(())
}

/// 取连接锁；锁中毒（前一条语句 panic）时取回内值继续——单用户桌面应用，
/// panic 后重试比永久不可用更符合用户预期。锁内不做任何 await，future 保持 Send。
pub(crate) fn lock<'a>(state: &'a tauri::State<'a, DbState>) -> Result<std::sync::MutexGuard<'a, Connection>, String> {
    match &**state {
        Ok(db) => Ok(db.conn.lock().unwrap_or_else(PoisonError::into_inner)),
        Err(e) => Err(format!("数据库不可用：{e}")),
    }
}

/// 执行一条语句（自动提交）。返回 { lastInsertId, rowsAffected }。
#[tauri::command]
pub(crate) async fn db_execute(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Vec<Value>,
) -> Result<Value, String> {
    check_no_tx_control(&sql)?;
    let conn = lock(&state)?;
    let binds = to_sql_values(&params);
    let affected = conn
        .execute(&sql, params_from_iter(as_params(&binds)))
        .map_err(|e| format!("SQL 执行失败：{e}（语句：{}）", sql.trim()))?;
    Ok(serde_json::json!({
        "lastInsertId": conn.last_insert_rowid(),
        "rowsAffected": affected,
    }))
}

/// 查询。行以 JSON 对象数组返回（列名→值，按 SQLite 运行时类型映射）。
#[tauri::command]
pub(crate) async fn db_select(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Vec<Value>,
) -> Result<Vec<Value>, String> {
    check_no_tx_control(&sql)?;
    let conn = lock(&state)?;
    let binds = to_sql_values(&params);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("查询准备失败：{e}（语句：{}）", sql.trim()))?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt
        .query(params_from_iter(as_params(&binds)))
        .map_err(|e| format!("查询失败：{e}（语句：{}）", sql.trim()))?;
    let mut out = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("查询失败：{e}（语句：{}）", sql.trim()))?
    {
        let mut map = serde_json::Map::new();
        for (i, name) in names.iter().enumerate() {
            let v = match row
                .get_ref(i)
                .map_err(|e| format!("读取列 {name} 失败：{e}"))?
            {
                SqlValueRef::Null => Value::Null,
                SqlValueRef::Integer(n) => serde_json::json!(n),
                SqlValueRef::Real(f) => serde_json::json!(f),
                // 本库 schema 无 BLOB 列；TEXT/BLOB 统一按 UTF-8 宽松解码兜底
                SqlValueRef::Text(s) | SqlValueRef::Blob(s) => {
                    Value::String(String::from_utf8_lossy(s).into_owned())
                }
            };
            map.insert(name.clone(), v);
        }
        out.push(Value::Object(map));
    }
    Ok(out)
}

/// 单事务执行一组语句：全程持有连接锁，BEGIN…COMMIT 之间不会有任何其他语句插入，
/// 任一失败整体回滚。返回最后一条 INSERT 的自增 id（无 INSERT 时为 0）。
#[tauri::command]
pub(crate) async fn db_transaction(
    state: tauri::State<'_, DbState>,
    statements: Vec<Stmt>,
) -> Result<i64, String> {
    let conn = lock(&state)?;
    if statements.is_empty() {
        return Ok(0);
    }
    conn.execute("BEGIN IMMEDIATE", [])
        .map_err(|e| format!("开启事务失败：{e}"))?;
    let mut last_id: i64 = 0;
    for st in &statements {
        let binds = to_sql_values(&st.params);
        match conn.execute(&st.sql, params_from_iter(as_params(&binds))) {
            Ok(_) => {
                let lid = conn.last_insert_rowid();
                if lid > 0 {
                    last_id = lid;
                }
            }
            Err(e) => {
                let _ = conn.execute("ROLLBACK", []);
                return Err(format!("事务执行失败，已整体回滚：{e}（语句：{}）", st.sql.trim()));
            }
        }
    }
    if let Err(e) = conn.execute("COMMIT", []) {
        let _ = conn.execute("ROLLBACK", []);
        return Err(format!("提交事务失败：{e}"));
    }
    Ok(last_id)
}

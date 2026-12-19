/**
 * jsdom 环境的公共垫片（界面交互用例用；node 用例里这些赋值无副作用）。
 *
 * 为什么要有这个文件：jsdom 不实现 ResizeObserver / scrollIntoView，
 * 而虚拟表格要靠 ResizeObserver 量容器高度。缺了它们，用例的失败原因会是
 * "环境少个 API"，而不是被测代码的问题——那种红既没用又误导人。
 *
 * 这里只做"存在且无害"的最小实现：不模拟真实尺寸（尺寸全 0 时虚拟窗口自然收敛到
 * 首屏若干行，用例正好按这个确定性来断言），也不引入第三方 polyfill 增加依赖面。
 */

class NoopResizeObserver {
  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}
}

const g = globalThis as unknown as {
  ResizeObserver?: typeof NoopResizeObserver;
};

if (g.ResizeObserver == null) {
  g.ResizeObserver = NoopResizeObserver;
}

if (typeof Element !== 'undefined' && Element.prototype.scrollIntoView == null) {
  Element.prototype.scrollIntoView = (): void => {};
}

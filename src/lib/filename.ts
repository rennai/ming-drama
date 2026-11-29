/** 下载文件名模板渲染：{剧名}{集}{标题} 变量替换 + 非法字符清洗 */
export function renderFileName(
  template: string,
  vars: { 剧名: string; 集: string; 标题: string },
): string {
  const name = template
    .replaceAll("{剧名}", vars.剧名)
    .replaceAll("{集}", vars.集)
    .replaceAll("{标题}", vars.标题);
  // 浏览器 download 属性不允许路径分隔符；替换为全角并清洗控制字符
  return name
    .replaceAll("/", "／")
    .replaceAll("\\", "＼")
    .replace(/[\u0000-\u001f<>:"|?*]/g, "")
    .trim();
}

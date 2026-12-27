"use client";

import { useEffect, useState } from "react";

/** 详情页切换路由和播放页等待取链共用同一提示，每次取链单独计时。 */
export function PlayLinkStatus() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <b>正在获取播放地址…</b>
      {slow && <div className="pbusy-sub">本次耗时较长，请稍候</div>}
    </>
  );
}

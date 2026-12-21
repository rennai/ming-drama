"use client";

import { useState } from "react";
import { BrandMark } from "@/components/brand-mark";

/** 登录表单（外观与原型一致）；登录/注册在包装层完成限速与锁定 */
export function LoginClient({
  openRegistration,
  inviteCodeRequired,
}: {
  openRegistration: boolean;
  inviteCodeRequired?: boolean;
}) {
  const [username, setUsername] = useState(
    process.env.NEXT_PUBLIC_FIXED_DATA === "1" ? "aming" : "",
  );
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [regOpen, setRegOpen] = useState(false);
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const from = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("from") : null;

  const login = async () => {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json()) as {
        error?: string;
        message?: string;
        user?: { role: string };
      };
      if (!res.ok) {
        setErr(data.message ?? "登录失败");
        setBusy(false);
        return;
      }
      // 登录成功：主题偏好本地预取,跳转来源页或首页（防 //evil.com 或 /\evil.com 开放重定向）
      window.location.href =
        from && from.startsWith("/") && !from.startsWith("//") && !from.startsWith("/\\") ? from : "/";
    } catch {
      setErr("网络错误,请重试");
      setBusy(false);
    }
  };

  const register = async () => {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password, name: username, inviteCode: invite || undefined }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setErr(data.message ?? "注册失败");
        setBusy(false);
        return;
      }
      await login();
    } catch {
      setErr("网络错误,请重试");
      setBusy(false);
    }
  };

  return (
    <div className="loginwrap">
      <form
        className="lcard"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          login();
        }}
      >
        <h2>
          <BrandMark h={21} />
          <span>
            Ming<i>Drama</i>
          </span>
        </h2>
        <div className="sub">小明短剧 · 家人朋友的小圈子影站 · 未登录看不到任何内容</div>
        <div className="fld2">
          <label>用户名</label>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="请输入用户名"
            autoComplete="username"
          />
        </div>
        <div className="fld2">
          <label>密码</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </div>
        {err && <div style={{ color: "var(--status-hot-text)", fontSize: 12.5, marginBottom: 10 }}>{err}</div>}
        <button className="btnin" type="submit" disabled={busy}>
          {busy ? "登录中…" : "登 录"}
        </button>
        <div className="dimnote" style={{ textAlign: "center", marginTop: 14 }}>
          账号由管理员创建 · 默认不开放注册
          {openRegistration && (
            <span
              style={{ display: "block", marginTop: 6, cursor: "pointer", textDecoration: "underline" }}
              onClick={() => setRegOpen(!regOpen)}
            >
              {regOpen ? "收起注册" : "开放注册?点此注册"}
            </span>
          )}
          {regOpen && (
            <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
              <input
                placeholder={inviteCodeRequired ? "邀请码(必填)" : "邀请码(如需要)"}
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                onKeyDown={(e) => {
                  // 注册面板内回车/「前往」应触发注册而非误提交登录（0003 审查 P2-11）
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!busy) register();
                  }
                }}
                style={{ flex: 1 }}
              />
              <button type="button" className="btn pri" disabled={busy} onClick={register}>
                注册
              </button>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
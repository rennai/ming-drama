"use client";

import { useState } from "react";
import { SiteShell } from "@/components/shell";
import { Modal } from "@/components/modal";
import { useSession, useToast } from "@/components/providers";
import { api } from "@/lib/client";

/** 个人设置（design.md §5.10）：外观（主题/字号大小）/ 播放 / 下载 / 通知 / 账号 */

export default function SettingsPage() {
  const toast = useToast();
  const { prefs, setPrefs, me, refreshMe } = useSession();
  const [scDraft, setScDraft] = useState<Record<string, string> | null>(null);
  const shortcuts = scDraft ?? {
    play: "Space",
    seekBack: "ArrowLeft",
    seekFwd: "ArrowRight",
    speedDown: "s",
    speedUp: "d",
    fullscreen: "f",
    pip: "p",
    ...(prefs.shortcuts ?? {}),
  };
  const setShortcuts = (m: Record<string, string>) => setScDraft({ ...(scDraft ?? {}), ...m });
  const [scOpen, setScOpen] = useState(false);
  const [tplDraft, setTplDraft] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [nameBusy, setNameBusy] = useState(false);

  const row = (n: string, ctl: React.ReactNode) => (
    <div className="setrow">
      <span className="sk">{n}</span>
      <div className="sv">{ctl}</div>
    </div>
  );

  const currentTpl = tplDraft ?? prefs.downloadTemplate;

  return (
    <SiteShell>
      <div style={{ maxWidth: 760, paddingTop: 12 }}>
        <div className="panelbox">
          <div className="pt">外观</div>
          <div className="pbody">
            {row(
              "主题",
              (
                [
                  { v: "system", n: "跟随系统" },
                  { v: "light", n: "浅色" },
                  { v: "dark", n: "深色" },
                ] as const
              ).map((o) => (
                <button
                  key={o.v}
                  className={"chip" + (prefs.theme === o.v ? " on" : "")}
                  onClick={() => setPrefs({ theme: o.v })}
                >
                  {o.n}
                </button>
              )),
            )}
            {row(
              "字号大小",
              (
                [
                  { v: "normal", n: "标准" },
                  { v: "large", n: "大字" },
                ] as const
              ).map((o) => (
                <button
                  key={o.v}
                  className={"chip" + ((prefs.uiScale ?? "normal") === o.v ? " on" : "")}
                  onClick={() => setPrefs({ uiScale: o.v })}
                >
                  {o.n}
                </button>
              )),
            )}
          </div>
        </div>
        <div className="panelbox">
          <div className="pt">播放</div>
          <div className="pbody">
            {row(
              "默认清晰度",
              (
                [
                  { v: "auto", n: "自动" },
                  { v: "1080P", n: "1080P" },
                  { v: "720P", n: "720P" },
                ] as const
              ).map((o) => (
                <button
                  key={o.v}
                  className={"chip" + (prefs.defaultQuality === o.v ? " on" : "")}
                  onClick={() => setPrefs({ defaultQuality: o.v })}
                >
                  {o.n}
                </button>
              )),
            )}
            {row(
              "倍速步长",
              (
                [
                  { v: 0.25, n: "0.25" },
                  { v: 0.5, n: "0.5" },
                  { v: 1, n: "1.0" },
                ] as const
              ).map((o) => (
                <button
                  key={o.v}
                  className={"chip" + (Number(prefs.speedStep) === o.v ? " on" : "")}
                  onClick={() => setPrefs({ speedStep: o.v })}
                >
                  {o.n}
                </button>
              )),
            )}
            {row(
              "快捷键",
              <>
                <button className="btn" onClick={() => setScOpen(true)}>
                  自定义
                </button>
                <span className="dimnote">空格/方向键/S/D/F/P · 长按画面临时 2 倍速</span>
              </>,
            )}
          </div>
        </div>
        <div className="panelbox">
          <div className="pt">下载</div>
          <div className="pbody">
            {row(
              "文件命名模板",
              <input
                value={currentTpl}
                onChange={(e) => setTplDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = currentTpl.trim();
                  if (!trimmed) {
                    setTplDraft(null);
                    return;
                  }
                  if (trimmed !== prefs.downloadTemplate) {
                    setPrefs({ downloadTemplate: trimmed });
                    toast("模板已保存");
                  }
                  setTplDraft(null);
                }}
              />,
            )}
          </div>
        </div>
        <div className="panelbox">
          <div className="pt">通知</div>
          <div className="pbody">
            {row(
              "新集提醒",
              <>
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.notifyNewEp}
                  className={"switch" + (prefs.notifyNewEp ? " on" : "")}
                  onClick={() => setPrefs({ notifyNewEp: !prefs.notifyNewEp })}
                >
                  <i />
                </button>
                <span className="dimnote">页面打开期间,Web Notification 提醒</span>
              </>,
            )}
          </div>
        </div>
        <div className="panelbox">
          <div className="pt">账号</div>
          <div className="pbody">
            {row("昵称", <b style={{ color: "var(--text-primary)" }}>{me?.user.name}</b>)}
            {row(
              "改名",
              <>
                <input
                  placeholder="新昵称"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  style={{ width: 160 }}
                />
                <button
                  className="btn"
                  disabled={nameBusy}
                  onClick={() => {
                    const trimmed = nameDraft.trim();
                    if (!trimmed) {
                      toast("请填写新昵称");
                      return;
                    }
                    setNameBusy(true);
                    api
                      .post("/api/me/profile", { name: trimmed })
                      .then(async () => {
                        setNameDraft("");
                        await refreshMe();
                        toast("昵称已修改");
                      })
                      .catch((e) => toast(e.message ?? "修改失败"))
                      .finally(() => setNameBusy(false));
                  }}
                >
                  {nameBusy ? "保存中…" : "保存"}
                </button>
              </>,
            )}
            {row("修改密码", <ChangePassword onDone={() => toast("密码已修改")} />)}
            {row(
              "登出所有设备",
              <button
                className="btn ghost"
                onClick={() =>
                  api.post("/api/auth/logout-all").then(() => {
                    window.location.href = "/login";
                  })
                }
              >
                登出所有设备
              </button>,
            )}
          </div>
        </div>
      </div>

      {/* 快捷键自定义弹层（宽屏居中、窄屏底抽屉，与播放页 .epanel 解耦） */}
      {scOpen && (
        <Modal title="快捷键自定义" onClose={() => setScOpen(false)}>
          <div className="dimnote">输入键名（如 Space / ArrowLeft / s），保存后页面级生效。</div>
          {(
            [
              ["play", "播放/暂停"],
              ["seekBack", "后退 5 秒"],
              ["seekFwd", "前进 5 秒"],
              ["speedDown", "降倍速"],
              ["speedUp", "升倍速"],
              ["fullscreen", "全屏"],
              ["pip", "画中画"],
            ] as [string, string][]
          ).map(([k, n]) => (
            <div className="setrow" key={k} style={{ padding: "7px 0" }}>
              <span className="sk" style={{ width: "var(--sk-w)" }}>
                {n}
              </span>
              <input
                className="inp"
                value={shortcuts[k] ?? ""}
                onChange={(e) => setShortcuts({ ...shortcuts, [k]: e.target.value })}
                style={{ width: 150 }}
              />
            </div>
          ))}
          <div className="modal-ft">
            <button type="button" className="btn ghost" onClick={() => setScOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className="btn pri"
              onClick={() => {
                setPrefs({ shortcuts });
                setScOpen(false);
                toast("快捷键已保存");
              }}
            >
              保存
            </button>
          </div>
        </Modal>
      )}
    </SiteShell>
  );
}

function ChangePassword({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <button className="btn" onClick={() => setOpen(true)}>
        修改
      </button>
    );
  }
  return (
    // 标准 <form onSubmit>（0003 §2.5）：密码管理器自动填充与移动端「前往」键；
    // display:contents 让表单在 .setrow .sv（flex 容器）里保持单行排布，不产生额外盒子
    <form
      style={{ display: "contents" }}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        if (!cur || next.length < 8) {
          toast("请填写当前密码，且新密码至少 8 位");
          return;
        }
        setBusy(true);
        api
          .post("/api/me/password", { currentPassword: cur, newPassword: next })
          .then(() => {
            setOpen(false);
            setCur("");
            setNext("");
            onDone();
          })
          .catch((e) => toast(e.message ?? "修改失败"))
          .finally(() => setBusy(false));
      }}
    >
      <input
        type="password"
        placeholder="当前密码"
        value={cur}
        onChange={(e) => setCur(e.target.value)}
        autoComplete="current-password"
        style={{ width: 140 }}
      />
      <input
        type="password"
        placeholder="新密码(≥8位)"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        autoComplete="new-password"
        style={{ width: 140 }}
      />
      <button className="btn pri" type="submit" disabled={busy}>
        {busy ? "提交中…" : "提交"}
      </button>
      <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
        取消
      </button>
    </form>
  );
}

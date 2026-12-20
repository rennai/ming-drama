"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SiteShell } from "@/components/shell";
import { Modal } from "@/components/modal";
import { useSession, useToast } from "@/components/providers";
import { api } from "@/lib/client";
import { clearCatalogCache } from "@/lib/catalog-cache";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  createColumnHelper,
  type SortingState,
} from "@tanstack/react-table";

/**
 * 管理后台（design.md §5.11，仅超管）：单页双面板（用户管理 / 系统配置）。
 * /admin/users、/admin/config 两地址直达并锚定对应面板；
 * 用户列表由 TanStack Table 承担排序，所有表单与确认均走独立通用弹层（.modalbk/.modal）。
 */

interface AdminUser {
  id: string;
  name: string;
  username: string | null;
  role: string;
  banned: boolean;
  banReason: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

interface CustomSourceItem {
  id: string;
  name: string;
  api: string;
  enabled: boolean;
}

interface SdkSignerStatus {
  configured: boolean;
  enabled: boolean;
  running: boolean;
  state: "disabled" | "idle" | "ready" | "degraded" | "cooldown";
  cooldownRemainingMs: number;
  failStreak: number;
  lastError: string | null;
  lastErrorAt: number | null;
  idleMs: number;
  cacheDirReady: boolean;
}

interface Cfg {
  builtinSources: { xifan: boolean; hema: boolean; overseas: boolean };
  customSources: CustomSourceItem[];
  openRegistration: boolean;
  inviteCodeRequired: boolean;
  hotwords: string[];
  defaultQuality: string;
  sdkSigner?: SdkSignerStatus;
}

interface InviteItem {
  id: number;
  code: string;
  maxUses: number;
  uses: number;
  expiresAt: number | null;
  disabled: boolean;
  createdAt: number;
}

type ActiveModal =
  | null
  | { kind: "new-user" }
  | { kind: "rename"; user: AdminUser }
  | { kind: "reset-password"; user: AdminUser }
  | { kind: "delete-user"; user: AdminUser }
  | { kind: "invites" }
  | { kind: "edit-source"; source: CustomSourceItem }
  | { kind: "delete-source"; source: CustomSourceItem };

function adminTime(ts: number | null): string {
  if (!ts || Number.isNaN(ts)) return "—";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function AdminPage() {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const { me, refreshMe } = useSession();
  const anchor = pathname.split("/")[2] ?? "users";

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [q, setQ] = useState("");
  const [appliedQ, setAppliedQ] = useState("");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [csName, setCsName] = useState("");
  const [csApi, setCsApi] = useState("");
  const [defQ, setDefQ] = useState("auto");
  const [hotwordsDraft, setHotwordsDraft] = useState("");

  const loadUsers = useCallback(
    (keyword?: string) => {
      const term = keyword !== undefined ? keyword : appliedQ;
      return api
        .get<{ users: AdminUser[] }>(`/api/admin/users?q=${encodeURIComponent(term)}`)
        .then((r) => setUsers(r.users));
    },
    [appliedQ],
  );

  const loadCfg = useCallback(
    () =>
      api.get<Cfg>("/api/admin/config").then((c) => {
        setCfg(c);
        setDefQ(c.defaultQuality);
        setHotwordsDraft(c.hotwords.join(","));
      }),
    [],
  );

  useEffect(() => {
    if (!me) return;
    if (me.user.role !== "admin") {
      router.replace("/");
      return;
    }
    loadUsers().catch(() => {});
    loadCfg().catch(() => {});
  }, [me, router, loadUsers, loadCfg]);

  // 路由锚定：直达 /admin/config 时平滑滚到配置面板
  useEffect(() => {
    if (anchor !== "config") return;
    const timer = setTimeout(() => {
      document.getElementById("panel-config")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
    return () => clearTimeout(timer);
  }, [anchor, cfg]);

  const columnHelper = createColumnHelper<AdminUser>();
  const columns = useMemo(
    () => [
      columnHelper.accessor("name", { header: "昵称" }),
      columnHelper.accessor("username", { header: "用户名" }),
      columnHelper.accessor("role", { header: "角色" }),
      columnHelper.accessor((u) => (u.banned ? "禁用" : "启用"), { id: "status", header: "状态" }),
      columnHelper.accessor((u) => (u.lastLoginAt ? new Date(u.lastLoginAt).getTime() : 0), {
        id: "lastLoginAt",
        header: "最近登录",
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const table = useReactTable({
    data: users,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });
  // 默认按原建号顺序；选择排序后由 TanStack Table 输出
  const displayUsers = sorting.length ? table.getRowModel().rows.map((r) => r.original) : users;

  if (!me || me.user.role !== "admin") return null;

  const isProtected = (u: AdminUser) => u.id === me.user.id || u.role === "admin";

  const patchUser = (id: string, action: string, extra?: Record<string, unknown>) => {
    const key = `user:${id}:${action}`;
    setBusyKey(key);
    return api
      .patch(`/api/admin/users/${id}`, { action, ...extra })
      .then(async () => {
        await loadUsers();
        if (action === "rename" && id === me.user.id) {
          await refreshMe();
        }
        toast(
          action === "disable"
            ? "已禁用（会话立即失效）"
            : action === "reset-password"
              ? id === me.user.id
                ? "密码已更新"
                : "密码已重置（旧设备已下线）"
              : "已生效",
        );
      })
      .catch((e) => {
        toast(e.message ?? "操作失败");
        throw e;
      })
      .finally(() => setBusyKey(null));
  };

  const saveCfg = (patch: Partial<Cfg>, key = "cfg") => {
    setBusyKey(key);
    return api
      .put<Cfg>("/api/admin/config", {
        ...(patch.builtinSources ? { builtin_sources: patch.builtinSources } : {}),
        ...(patch.openRegistration !== undefined ? { open_registration: patch.openRegistration } : {}),
        ...(patch.inviteCodeRequired !== undefined ? { invite_code_required: patch.inviteCodeRequired } : {}),
        ...(patch.hotwords ? { hotwords: patch.hotwords } : {}),
        ...(patch.defaultQuality ? { default_quality: patch.defaultQuality } : {}),
      })
      .then((c) => {
        if (patch.builtinSources) clearCatalogCache();
        setCfg(c);
        setDefQ(c.defaultQuality);
        setHotwordsDraft(c.hotwords.join(","));
        toast("配置已保存");
      })
      .catch((e) => toast(e.message ?? "保存失败"))
      .finally(() => setBusyKey(null));
  };

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      if (q || appliedQ) {
        setQ("");
        setAppliedQ("");
        loadUsers("").catch(() => {});
      }
    } else {
      setSearchOpen(true);
    }
  };

  const submitSearch = (e?: React.FormEvent) => {
    e?.preventDefault();
    const term = q.trim();
    setAppliedQ(term);
    loadUsers(term).catch(() => {});
  };

  const testCustomSource = (apiUrl: string, key: string) => {
    const trimmed = apiUrl.trim();
    if (!trimmed) {
      toast("请先填写苹果 CMS JSON 接口地址");
      return;
    }
    setBusyKey(key);
    api
      .get<{ ok: boolean; message?: string; count?: number }>(
        `/api/admin/custom-sources?api=${encodeURIComponent(trimmed)}`,
      )
      .then((r) => toast(r.ok ? `测试通过(返回 ${r.count} 条)` : `测试失败：${r.message}`))
      .catch((e) => toast(e.message ?? "测试失败"))
      .finally(() => setBusyKey(null));
  };

  const addCustomSource = () => {
    const name = csName.trim();
    const url = csApi.trim();
    if (!name || !url) {
      toast("请填写名称和苹果 CMS 接口地址");
      return;
    }
    setBusyKey("cs:add");
    api
      .post("/api/admin/custom-sources", { action: "add", name, api: url })
      .then(() => {
        clearCatalogCache();
        setCsName("");
        setCsApi("");
        return loadCfg();
      })
      .then(() => toast("已添加自定义源"))
      .catch((e) => toast(e.message ?? "添加失败"))
      .finally(() => setBusyKey(null));
  };

  const currentSort = sorting[0]?.id ?? "default";

  return (
    <SiteShell>
      <div className="dimnote" style={{ margin: "14px 0 8px" }}>
        仅超级管理员可见
      </div>
      {/* 用户管理 */}
      <div className="panelbox" id="panel-users">
        <div className="pt">
          用户管理
          <div className="pt-acts">
            <button className="more" onClick={() => setModal({ kind: "new-user" })}>
              + 新建用户
            </button>
            <button className="more" onClick={toggleSearch}>
              {searchOpen ? "收起搜索" : "搜索"}
            </button>
          </div>
        </div>
        {searchOpen && (
          <div style={{ padding: "10px 14px 6px", borderBottom: "1px solid var(--border-subtle)" }}>
            <form className="frow" onSubmit={submitSearch}>
              <input
                className="inp"
                placeholder="按用户名/昵称搜索"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                style={{ flex: "1 1 160px", maxWidth: 260 }}
              />
              <button type="submit" className="btn pri sm">
                搜索
              </button>
              {(q || appliedQ) && (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    setQ("");
                    setAppliedQ("");
                    loadUsers("").catch(() => {});
                  }}
                >
                  清空
                </button>
              )}
              <span className="dimnote" style={{ marginLeft: "auto" }}>
                排序
              </span>
              {(
                [
                  ["default", "默认"],
                  ["lastLoginAt", "最近登录"],
                  ["status", "状态"],
                ] as const
              ).map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  className={"chip" + (currentSort === id ? " on" : "")}
                  onClick={() =>
                    setSorting(id === "default" ? [] : [{ id, desc: id === "lastLoginAt" }])
                  }
                >
                  {label}
                </button>
              ))}
            </form>
          </div>
        )}
        <div className="pbody">
          {displayUsers.length === 0 ? (
            <div className="emptyhint">
              {appliedQ ? `未找到与「${appliedQ}」匹配的用户` : "暂无用户"}
            </div>
          ) : (
            displayUsers.map((u) => (
              <div className="lrow urow" key={u.id}>
                <div className="li">
                  <b>
                    {u.name}
                    {u.id === me.user.id && (
                      <span className="bdg solo" style={{ position: "static", marginLeft: 6 }}>
                        我
                      </span>
                    )}
                  </b>
                  <div className="m2">
                    <span>{u.role === "admin" ? "超管" : "用户"}</span>
                    <span style={{ color: u.banned ? "var(--status-danger)" : "var(--status-ok)" }}>
                      {u.banned ? "禁用" : "启用"}
                    </span>
                    <span>
                      最近登录 {adminTime(u.lastLoginAt ? new Date(u.lastLoginAt).getTime() : null)}
                    </span>
                  </div>
                </div>
                <div className="acts">
                  <button className="btn" onClick={() => setModal({ kind: "rename", user: u })}>
                    编辑
                  </button>
                  <button
                    className="btn"
                    onClick={() => setModal({ kind: "reset-password", user: u })}
                  >
                    重置密码
                  </button>
                  {isProtected(u) ? (
                    <span className="dimnote">不可禁用/删除</span>
                  ) : (
                    <>
                      <button
                        className="btn"
                        disabled={busyKey === `user:${u.id}:${u.banned ? "enable" : "disable"}`}
                        onClick={() => patchUser(u.id, u.banned ? "enable" : "disable")}
                      >
                        {u.banned ? "启用" : "禁用"}
                      </button>
                      <button
                        className="btn ghost"
                        onClick={() => setModal({ kind: "delete-user", user: u })}
                      >
                        删除
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 系统配置 */}
      <div className={"panelbox" + (anchor === "config" ? " hl" : "")} id="panel-config">
        <div className="pt">系统配置</div>
        <div className="pbody">
          <div className="setrow">
            <span className="sk">内置来源</span>
            <div className="sv">
              <span className="bdg free" style={{ position: "static" }}>
                红果(核心,不可关)
              </span>
              {cfg &&
                (["xifan", "hema", "overseas"] as const).map((k) => (
                  <button
                    key={k}
                    className={"chip" + (cfg.builtinSources[k] ? " on" : "")}
                    disabled={busyKey === `src:${k}`}
                    onClick={() =>
                      saveCfg(
                        { builtinSources: { ...cfg.builtinSources, [k]: !cfg.builtinSources[k] } },
                        `src:${k}`,
                      )
                    }
                  >
                    {{ xifan: "西饭", hema: "河马", overseas: "海外源" }[k]}{" "}
                    {cfg.builtinSources[k] ? "开" : "关"}
                  </button>
                ))}
            </div>
          </div>

          {process.env.NEXT_PUBLIC_FIXED_DATA !== "1" && cfg?.sdkSigner && (() => {
            const s = cfg.sdkSigner;
            const stateLabel =
              s.state === "ready"
                ? "运行中"
                : s.state === "idle"
                  ? "待命"
                  : s.state === "degraded"
                    ? "降级中"
                    : s.state === "cooldown"
                      ? `冷却中（剩余 ${Math.ceil(s.cooldownRemainingMs / 1000)} 秒）`
                      : "未启用";
            const stateColor =
              s.state === "ready"
                ? "var(--status-ok)"
                : s.state === "degraded"
                  ? "var(--status-hot-text)"
                  : s.state === "cooldown"
                    ? "var(--status-danger)"
                    : "var(--text-muted)";
            return (
              <div className="setrow" id="row-sdk-signer">
                <span className="sk">外部签名服务</span>
                <div className="sv" style={{ flexWrap: "wrap", gap: 8 }}>
                  <span className="bdg free" style={{ position: "static", color: stateColor }}>
                    {stateLabel}
                  </span>
                  <span className="dimnote">
                    {s.enabled
                      ? `闲置 ${Math.round(s.idleMs / 60_000)} 分钟退出 · ${s.cacheDirReady ? "缓存就绪" : "首次待初始化"}`
                      : s.configured
                        ? "已配置入口但文件不可用"
                        : "未挂载（仅走官网公开线路）"}
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busyKey === "signer:refresh"}
                    onClick={() => {
                      setBusyKey("signer:refresh");
                      loadCfg().finally(() => setBusyKey(null));
                    }}
                  >
                    {busyKey === "signer:refresh" ? "刷新中…" : "刷新状态"}
                  </button>
                  {s.lastError && (
                    <span className="dimnote" style={{ flexBasis: "100%", color: "var(--status-danger)" }}>
                      最近错误：{s.lastError.slice(0, 120)}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}

          <div className="setrow">
            <span className="sk">开放注册</span>
            <div className="sv">
              <span className="switem">
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(cfg?.openRegistration)}
                  aria-label="开放注册"
                  className={"switch" + (cfg?.openRegistration ? " on" : "")}
                  onClick={() => cfg && saveCfg({ openRegistration: !cfg.openRegistration }, "reg")}
                >
                  <i />
                </button>
                <span className="dimnote">开放注册(默认关闭)</span>
              </span>
              <span className="switem">
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(cfg?.inviteCodeRequired)}
                  aria-label="要求邀请码"
                  className={"switch" + (cfg?.inviteCodeRequired ? " on" : "")}
                  onClick={() =>
                    cfg && saveCfg({ inviteCodeRequired: !cfg.inviteCodeRequired }, "invreq")
                  }
                >
                  <i />
                </button>
                <span className="dimnote">要求邀请码</span>
              </span>
              <button className="btn sm" onClick={() => setModal({ kind: "invites" })}>
                管理邀请码
              </button>
            </div>
          </div>

          <div className="setrow">
            <span className="sk">默认清晰度</span>
            <div className="sv">
              {["auto", "1080P", "720P"].map((v) => (
                <button
                  key={v}
                  className={"chip" + (defQ === v ? " on" : "")}
                  disabled={busyKey === `q:${v}`}
                  onClick={() => {
                    setDefQ(v);
                    saveCfg({ defaultQuality: v }, `q:${v}`);
                  }}
                >
                  {v === "auto" ? "自动" : v}
                </button>
              ))}
            </div>
          </div>

          <div className="setrow">
            <span className="sk">热搜词</span>
            <div className="sv">
              <input
                value={hotwordsDraft}
                onChange={(e) => setHotwordsDraft(e.target.value)}
                placeholder="用逗号分隔，如：逆袭,闪婚,重生"
              />
              <button
                className="btn"
                disabled={busyKey === "hotwords"}
                onClick={() =>
                  saveCfg(
                    {
                      hotwords: hotwordsDraft
                        .split(/[,，]/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                    "hotwords",
                  )
                }
              >
                保存
              </button>
            </div>
          </div>

          <div className="setrow">
            <span className="sk">自定义源</span>
            <div className="sv">
              {(cfg?.customSources ?? []).length > 0 && (
                <div className="sublist">
                  {(cfg?.customSources ?? []).map((cs) => (
                    <div key={cs.id} className="subitem">
                      <div className="submeta">
                        <b>
                          {cs.name}{" "}
                          <span
                            style={{
                              fontWeight: 500,
                              fontSize: "var(--fs-xs)",
                              color: cs.enabled ? "var(--status-ok)" : "var(--text-muted)",
                            }}
                          >
                            {cs.enabled ? "已启用" : "已停用"}
                          </span>
                        </b>
                        <span>{cs.api}</span>
                      </div>
                      <div className="subacts">
                        <button
                          className="btn sm"
                          disabled={busyKey === `cs:test:${cs.id}`}
                          onClick={() => testCustomSource(cs.api, `cs:test:${cs.id}`)}
                        >
                          {busyKey === `cs:test:${cs.id}` ? "测试中…" : "测试"}
                        </button>
                        <button
                          className="btn sm"
                          onClick={() => setModal({ kind: "edit-source", source: cs })}
                        >
                          编辑
                        </button>
                        <button
                          className="btn sm"
                          disabled={busyKey === `cs:toggle:${cs.id}`}
                          onClick={() => {
                            setBusyKey(`cs:toggle:${cs.id}`);
                            api
                              .post("/api/admin/custom-sources", { action: "toggle", id: cs.id })
                              .then(() => {
                                clearCatalogCache();
                                return loadCfg();
                              })
                              .then(() => toast(cs.enabled ? "已停用" : "已启用"))
                              .catch((e) => toast(e.message ?? "操作失败"))
                              .finally(() => setBusyKey(null));
                          }}
                        >
                          {cs.enabled ? "停用" : "启用"}
                        </button>
                        <button
                          className="btn ghost sm"
                          onClick={() => setModal({ kind: "delete-source", source: cs })}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <input
                placeholder="名称"
                value={csName}
                onChange={(e) => setCsName(e.target.value)}
                style={{ width: 120 }}
              />
              <input
                placeholder="苹果 CMS JSON 接口地址"
                value={csApi}
                onChange={(e) => setCsApi(e.target.value)}
              />
              <button className="btn" disabled={busyKey === "cs:add"} onClick={addCustomSource}>
                {busyKey === "cs:add" ? "添加中…" : "添加"}
              </button>
              <button
                className="btn ghost"
                disabled={busyKey === "cs:test:draft"}
                onClick={() => testCustomSource(csApi, "cs:test:draft")}
              >
                {busyKey === "cs:test:draft" ? "测试中…" : "测试"}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 通用弹层：与播放页 .epanel 解耦，宽屏居中、窄屏底部抽屉 */}
      {modal?.kind === "new-user" && (
        <Modal title="新建用户" onClose={() => setModal(null)}>
          <NewUserForm
            onDone={() => {
              setModal(null);
              loadUsers();
            }}
            onCancel={() => setModal(null)}
          />
        </Modal>
      )}

      {modal?.kind === "rename" && (
        <Modal title={`编辑昵称 · ${modal.user.name}`} onClose={() => setModal(null)}>
          <RenameForm
            initialName={modal.user.name}
            onSubmit={async (name) => {
              await patchUser(modal.user.id, "rename", { name });
              setModal(null);
            }}
            onCancel={() => setModal(null)}
          />
        </Modal>
      )}

      {modal?.kind === "reset-password" && (
        <Modal title={`重置密码 · ${modal.user.name}`} onClose={() => setModal(null)}>
          <ResetPasswordForm
            isSelf={modal.user.id === me.user.id}
            onSubmit={async (password) => {
              await patchUser(modal.user.id, "reset-password", { password });
              setModal(null);
            }}
            onCancel={() => setModal(null)}
          />
        </Modal>
      )}

      {modal?.kind === "delete-user" && (
        <Modal title="删除用户" onClose={() => setModal(null)}>
          <ConfirmDeleteModal
            message={`确认删除用户「${modal.user.name}」？删除后将同时清空该用户的观看历史、收藏、下载记录与个人设置，且不可恢复。`}
            onConfirm={async () => {
              await api.del(`/api/admin/users/${modal.user.id}`);
              await loadUsers();
              toast("已删除用户");
              setModal(null);
            }}
            onCancel={() => setModal(null)}
          />
        </Modal>
      )}

      {modal?.kind === "invites" && (
        <Modal title="邀请码管理" onClose={() => setModal(null)}>
          <InvitesManager />
        </Modal>
      )}

      {modal?.kind === "edit-source" && (
        <Modal title={`编辑自定义源 · ${modal.source.name}`} onClose={() => setModal(null)}>
          <EditSourceForm
            source={modal.source}
            onDone={() => {
              setModal(null);
              loadCfg();
            }}
            onCancel={() => setModal(null)}
          />
        </Modal>
      )}

      {modal?.kind === "delete-source" && (
        <Modal title="删除自定义源" onClose={() => setModal(null)}>
          <ConfirmDeleteModal
            message={`确认删除自定义源「${modal.source.name}」？`}
            onConfirm={async () => {
              await api.post("/api/admin/custom-sources", {
                action: "remove",
                id: modal.source.id,
              });
              clearCatalogCache();
              await loadCfg();
              toast("已删除自定义源");
              setModal(null);
            }}
            onCancel={() => setModal(null)}
          />
        </Modal>
      )}
    </SiteShell>
  );
}

function NewUserForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const u = username.trim();
    const n = name.trim();
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(u)) {
      toast("用户名需 2–32 位字母、数字、- 或 _");
      return;
    }
    if (!n) {
      toast("请填写昵称");
      return;
    }
    if (password.length < 8) {
      toast("初始密码至少 8 位");
      return;
    }
    setBusy(true);
    api
      .post("/api/admin/users", { username: u, name: n, password })
      .then(() => {
        toast("已创建");
        onDone();
      })
      .catch((err) => toast(err.message ?? "创建失败"))
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      <div className="modal-fld">
        <label>用户名</label>
        <input
          className="inp"
          autoFocus
          placeholder="字母数字与 - _，至少 2 位"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </div>
      <div className="modal-fld">
        <label>昵称</label>
        <input
          className="inp"
          placeholder="展示名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="modal-fld">
        <label>初始密码</label>
        <input
          className="inp"
          type="password"
          autoComplete="new-password"
          placeholder="至少 8 位"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <div className="modal-ft">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn pri" disabled={busy}>
          {busy ? "创建中…" : "创建"}
        </button>
      </div>
    </form>
  );
}

function RenameForm({
  initialName,
  onSubmit,
  onCancel,
}: {
  initialName: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      toast("昵称不能为空");
      return;
    }
    setBusy(true);
    onSubmit(trimmed)
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      <div className="modal-fld">
        <label>新昵称</label>
        <input
          className="inp"
          autoFocus
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="modal-ft">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn pri" disabled={busy}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </form>
  );
}

function ResetPasswordForm({
  isSelf,
  onSubmit,
  onCancel,
}: {
  isSelf: boolean;
  onSubmit: (password: string) => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      toast("新密码至少 8 位");
      return;
    }
    setBusy(true);
    onSubmit(password)
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      <div className="modal-fld">
        <label>新密码</label>
        <input
          className="inp"
          type="password"
          autoFocus
          autoComplete="new-password"
          placeholder="至少 8 位"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {!isSelf && (
        <div className="dimnote">重置后该用户在所有设备上的登录会话将立即失效。</div>
      )}
      <div className="modal-ft">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn pri" disabled={busy}>
          {busy ? "重置中…" : "确认重置"}
        </button>
      </div>
    </form>
  );
}

function ConfirmDeleteModal({
  message,
  onConfirm,
  onCancel,
}: {
  message: string;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  return (
    <>
      <div style={{ fontSize: "var(--fs-base)", lineHeight: 1.6, color: "var(--text-secondary)" }}>{message}</div>
      <div className="modal-ft">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onConfirm()
              .catch((e) => toast(e.message ?? "删除失败"))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "删除中…" : "确认删除"}
        </button>
      </div>
    </>
  );
}

function EditSourceForm({
  source,
  onDone,
  onCancel,
}: {
  source: CustomSourceItem;
  onDone: () => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(source.name);
  const [apiUrl, setApiUrl] = useState(source.api);
  const [busy, setBusy] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    const a = apiUrl.trim();
    if (!n || !a) {
      toast("请填写名称和接口地址");
      return;
    }
    setBusy(true);
    api
      .post("/api/admin/custom-sources", { action: "update", id: source.id, name: n, api: a })
      .then(() => {
        clearCatalogCache();
        toast("已更新自定义源");
        onDone();
      })
      .catch((err) => toast(err.message ?? "更新失败"))
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      <div className="modal-fld">
        <label>名称</label>
        <input
          className="inp"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="modal-fld">
        <label>苹果 CMS JSON 接口地址</label>
        <input className="inp" value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} />
      </div>
      <div className="modal-ft">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn pri" disabled={busy}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </form>
  );
}

function InvitesManager() {
  const toast = useToast();
  const [items, setItems] = useState<InviteItem[]>([]);
  const [maxUses, setMaxUses] = useState("1");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState(0);

  const load = useCallback(
    () =>
      api
        .get<{ items: InviteItem[] }>("/api/admin/invites")
        .then((r) => {
          setItems(r.items);
          setLoadedAt(Date.now());
        })
        .catch((e) => toast(e.message ?? "读取邀请码失败"))
        .finally(() => setLoading(false)),
    [toast],
  );

  useEffect(() => {
    let active = true;
    api
      .get<{ items: InviteItem[] }>("/api/admin/invites")
      .then((r) => {
        if (!active) return;
        setItems(r.items);
        setLoadedAt(Date.now());
      })
      .catch((e) => {
        if (active) toast(e.message ?? "读取邀请码失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [toast]);

  const generate = (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    api
      .post<{ code: string }>("/api/admin/invites", {
        maxUses: Number(maxUses) || 1,
        days: Number(days) || 7,
      })
      .then((r) => {
        toast(`已生成邀请码：${r.code}`);
        return load();
      })
      .catch((err) => toast(err.message ?? "生成失败"))
      .finally(() => setBusy(false));
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast("已复制邀请码");
    } catch {
      toast(`邀请码：${code}`);
    }
  };

  const disableCode = (code: string) => {
    api
      .patch("/api/admin/invites", { code })
      .then(() => {
        toast("已停用邀请码");
        return load();
      })
      .catch((e) => toast(e.message ?? "操作失败"));
  };

  return (
    <>
      <form onSubmit={generate} className="frow">
        <span className="dimnote">次数</span>
        <input
          className="inp"
          type="number"
          min={1}
          max={100}
          value={maxUses}
          onChange={(e) => setMaxUses(e.target.value)}
          style={{ width: 68 }}
        />
        <span className="dimnote">天数</span>
        <input
          className="inp"
          type="number"
          min={1}
          max={365}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          style={{ width: 68 }}
        />
        <button type="submit" className="btn pri sm" disabled={busy} style={{ marginLeft: "auto" }}>
          {busy ? "生成中…" : "+ 生成邀请码"}
        </button>
      </form>
      <div className="dimnote">仅当开启「开放注册」与「要求邀请码」时生效。</div>
      {loading ? (
        <div className="dimnote">加载中…</div>
      ) : items.length === 0 ? (
        <div className="emptyhint" style={{ padding: "18px 0" }}>
          暂无邀请码，点击上方生成
        </div>
      ) : (
        <div className="sublist">
          {items.map((inv) => {
            const expired = inv.expiresAt !== null && loadedAt > 0 && inv.expiresAt <= loadedAt;
            const exhausted = inv.uses >= inv.maxUses;
            const inactive = inv.disabled || expired || exhausted;
            const statusText = inv.disabled
              ? "已停用"
              : expired
                ? "已过期"
                : exhausted
                  ? "已用完"
                  : "有效";
            return (
              <div key={inv.id} className="subitem">
                <div className="submeta">
                  <b style={{ fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
                    {inv.code}
                  </b>
                  <span>
                    <span style={{ color: inactive ? "var(--text-muted)" : "var(--status-ok)" }}>
                      {statusText}
                    </span>
                    {" · "}已用 {inv.uses}/{inv.maxUses}
                    {inv.expiresAt ? ` · 有效期至 ${adminTime(inv.expiresAt)}` : ""}
                  </span>
                </div>
                <div className="subacts">
                  <button type="button" className="btn sm" onClick={() => copyCode(inv.code)}>
                    复制
                  </button>
                  {!inv.disabled && !expired && !exhausted && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => disableCode(inv.code)}
                    >
                      停用
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

import { getConfig } from "@/lib/config";
import { bootstrapOnce } from "@/lib/bootstrap";
import { LoginClient } from "./login-client";

export const dynamic = "force-dynamic";

/** 登录页（唯一游客可见页，design.md §4.1） */
export default async function LoginPage() {
  await bootstrapOnce();
  return (
    <LoginClient
      openRegistration={getConfig<boolean>("open_registration", false)}
      inviteCodeRequired={getConfig<boolean>("invite_code_required", false)}
    />
  );
}

import { redirect } from "next/navigation";

/** /admin → /admin/users（原型的单页三面板；三条地址均可达） */
export default function AdminIndex() {
  redirect("/admin/users");
}

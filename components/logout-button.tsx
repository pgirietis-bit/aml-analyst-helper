"use client";

import { Button } from "@/components/ui/button";
import { useLogout } from "@/components/session-guard";

export function LogoutButton() {
  const logout = useLogout();
  return <Button onClick={logout}>Logout</Button>;
}

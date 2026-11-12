import { Navigate, Outlet, useLocation } from "react-router"
import { useSession } from "@/app/providers"
import type { Role } from "@/types/domain"
import { LoadingState } from "@/components/ui"

export function RequireAuth({ role }: { role?: Role }) {
  const { user, loading } = useSession()
  const location = useLocation()
  if (loading) return <LoadingState />
  if (!user)
    return (
      <Navigate
        to={`/login?redirect=${encodeURIComponent(location.pathname)}`}
        replace
      />
    )
  if (role && user.role !== role) return <Navigate to="/403" replace />
  return <Outlet />
}

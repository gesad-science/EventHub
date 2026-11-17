import {
  Bell,
  CalendarDays,
  ChevronDown,
  CircleUserRound,
  FileCheck2,
  LayoutDashboard,
  LogOut,
  Menu,
  ScanLine,
  Search,
  TicketCheck,
  WalletCards,
  X,
} from "lucide-react"
import { useState } from "react"
import { Link, NavLink, Outlet, useNavigate } from "react-router"
import { useSession } from "@/app/providers"
import { config } from "@/app/config/env"
import { services } from "@/app/config/services"
import type { DemoScenario } from "@/types/domain"
import { Button, Select, ToastProvider, cx, useToast } from "./ui"
import { useQueryClient } from "@tanstack/react-query"

function Logo({ light = false }: { light?: boolean }) {
  return (
    <Link
      to="/"
      className={cx(
        "flex items-center gap-2.5 font-display text-lg font-extrabold tracking-[-.03em]",
        light ? "text-white" : "text-[#17233d]",
      )}
    >
      <span className="grid size-8 place-items-center rounded-xl bg-[#276EF1] text-white">
        <CalendarDays className="size-4" />
      </span>
      EventHub
    </Link>
  )
}

function UserMenu() {
  const { user, logout } = useSession()
  const navigate = useNavigate()
  if (!user)
    return (
      <div className="flex items-center gap-2">
        <Link to="/login">
          <Button variant="ghost">Entrar</Button>
        </Link>
        <Link to="/cadastro">
          <Button>Criar conta</Button>
        </Link>
      </div>
    )
  return (
    <div className="flex items-center gap-2">
      <Link
        to="/app/notificacoes"
        className="rounded-xl p-2.5 text-[#657188] hover:bg-slate-100"
        aria-label="Notificações"
      >
        <Bell className="size-5" />
      </Link>
      <button
        onClick={async () => {
          await logout()
          navigate("/")
        }}
        className="group flex items-center gap-2 rounded-xl border border-[#e1e6ef] px-2 py-1.5 text-left"
      >
        <span className="grid size-8 place-items-center rounded-lg bg-[#eaf1ff] text-xs font-bold text-[#276EF1]">
          {user.name
            .split(" ")
            .map((part) => part[0])
            .slice(0, 2)
            .join("")}
        </span>
        <span className="hidden sm:block">
          <span className="block max-w-28 truncate text-xs font-semibold text-[#26334b]">
            {user.name}
          </span>
          <span className="block text-[10px] text-[#8390a4]">
            {user.role === "organizer" ? "Organizador" : "Participante"}
          </span>
        </span>
        <ChevronDown className="hidden size-3 text-[#8390a4] sm:block" />
      </button>
    </div>
  )
}

export function PublicLayout() {
  const [open, setOpen] = useState(false)
  return (
    <ToastProvider>
      <div className="min-h-screen bg-[#f8f9fc] text-[#17233d]">
        <header className="sticky top-0 z-40 border-b border-[#e5e9f1] bg-white/90 backdrop-blur-xl">
          <div className="mx-auto flex h-17 max-w-7xl items-center justify-between px-5 lg:px-8">
            <Logo />
            <nav className="hidden items-center gap-8 text-sm font-medium text-[#59667c] md:flex">
              <NavLink
                to="/"
                className={({ isActive }) =>
                  cx("hover:text-[#276EF1]", isActive && "text-[#276EF1]")
                }
              >
                Início
              </NavLink>
              <NavLink
                to="/eventos"
                className={({ isActive }) =>
                  cx("hover:text-[#276EF1]", isActive && "text-[#276EF1]")
                }
              >
                Explorar eventos
              </NavLink>
              <Link to="/app/inscricoes" className="hover:text-[#276EF1]">
                Minhas inscrições
              </Link>
            </nav>
            <div className="hidden md:block">
              <UserMenu />
            </div>
            <button
              className="md:hidden"
              onClick={() => setOpen(!open)}
              aria-label="Menu"
            >
              {open ? <X /> : <Menu />}
            </button>
          </div>
          {open && (
            <div className="grid gap-3 border-t bg-white p-5 md:hidden">
              <Link onClick={() => setOpen(false)} to="/">
                Início
              </Link>
              <Link onClick={() => setOpen(false)} to="/eventos">
                Explorar eventos
              </Link>
              <Link onClick={() => setOpen(false)} to="/app/inscricoes">
                Minhas inscrições
              </Link>
              <UserMenu />
            </div>
          )}
        </header>
        <main>
          <Outlet />
        </main>
        <footer className="border-t border-[#e1e6ef] bg-[#10192c] text-white">
          <div className="mx-auto grid max-w-7xl gap-10 px-5 py-12 md:grid-cols-3 lg:px-8">
            <div>
              <Logo light />
              <p className="mt-4 max-w-sm text-sm leading-6 text-slate-400">
                Eventos acadêmicos e profissionais, da descoberta ao
                certificado, em uma experiência simples.
              </p>
            </div>
            <div>
              <p className="mb-3 text-sm font-bold">Plataforma</p>
              <div className="grid gap-2 text-sm text-slate-400">
                <Link to="/eventos">Explorar eventos</Link>
                <Link to="/app/inscricoes">Minhas inscrições</Link>
                <Link to="/organizador">Área do organizador</Link>
              </div>
            </div>
            <div>
              <p className="mb-3 text-sm font-bold">Projeto acadêmico</p>
              <p className="text-sm leading-6 text-slate-400">
                Arquitetura de Software · UECE
                <br />
                Catálogo, identidade, inscrições e pagamentos (checkout simulado) reais.
              </p>
            </div>
          </div>
        </footer>
      </div>
    </ToastProvider>
  )
}

const participantNav = [
  ["/app", LayoutDashboard, "Visão geral"],
  ["/app/inscricoes", TicketCheck, "Inscrições"],
  ["/app/certificados", FileCheck2, "Certificados"],
  ["/app/notificacoes", Bell, "Notificações"],
  ["/app/perfil", CircleUserRound, "Meu perfil"],
] as const
const organizerNav = [
  ["/organizador", LayoutDashboard, "Dashboard"],
  ["/organizador/eventos", CalendarDays, "Eventos"],
  ["/organizador/inscricoes", TicketCheck, "Inscrições"],
  ["/organizador/checkin", ScanLine, "Check-in"],
  ["/organizador/pagamentos", WalletCards, "Pagamentos"],
  ["/organizador/certificados", FileCheck2, "Certificados"],
  ["/organizador/relatorios", LayoutDashboard, "Relatórios"],
] as const

function DemoControls() {
  const toast = useToast()
  const query = useQueryClient()
  if (!config.enableDemoControls) return null
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-3">
      <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-500">
        Cenário demo
      </p>
      <Select
        className="demo-scenario-select h-9 w-full border-[#d8deea] bg-white text-xs text-[#1f2937] focus-visible:border-[#276EF1] focus-visible:ring-2 focus-visible:ring-[#93c5fd]"
        defaultValue={services.demo.getScenario()}
        onChange={async (e) => {
          await services.demo.setScenario(e.target.value as DemoScenario)
          query.clear()
          toast("Cenário de demonstração atualizado")
        }}
      >
        <option value="normal">Operação normal</option>
        <option value="notification_failure">Falha de notificação</option>
        <option value="service_unavailable">Serviço indisponível</option>
        <option value="timeout">Timeout simulado</option>
      </Select>
      <button
        className="mt-2 text-xs text-slate-400 hover:text-white"
        onClick={async () => {
          await services.demo.reset()
          query.clear()
          toast("Dados iniciais restaurados")
        }}
      >
        Restaurar dados
      </button>
    </div>
  )
}

export function AppLayout({ organizer = false }: { organizer?: boolean }) {
  const [open, setOpen] = useState(false)
  const { user, logout } = useSession()
  const navigate = useNavigate()
  const nav = organizer ? organizerNav : participantNav
  return (
    <ToastProvider>
      <div className="min-h-screen bg-[#f6f8fc]">
        <aside
          className={cx(
            "fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-[#10192c] p-4 text-white transition-transform lg:translate-x-0",
            open ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <div className="flex h-12 items-center justify-between px-2">
            <Logo light />
            <button onClick={() => setOpen(false)} className="lg:hidden">
              <X />
            </button>
          </div>
          <div className="mt-6 px-2 text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">
            {organizer ? "Gestão da organização" : "Área do participante"}
          </div>
          <nav className="mt-3 flex-1 space-y-1">
            {nav.map(([to, Icon, label]) => (
              <NavLink
                key={to}
                to={to}
                end={to === "/app" || to === "/organizador"}
                onClick={() => setOpen(false)}
                className={({ isActive }) =>
                  cx(
                    "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition",
                    isActive
                      ? "bg-[#276EF1] text-white"
                      : "text-slate-400 hover:bg-white/5 hover:text-white",
                  )
                }
              >
                <Icon className="size-4" />
                {label}
              </NavLink>
            ))}
          </nav>
          <DemoControls />
          <button
            onClick={async () => {
              await logout()
              navigate("/")
            }}
            className="mt-3 flex items-center gap-3 rounded-xl px-3 py-2 text-sm text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <LogOut className="size-4" /> Sair
          </button>
        </aside>
        {open && (
          <button
            className="fixed inset-0 z-40 bg-black/30 lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Fechar menu"
          />
        )}
        <div className="lg:pl-64">
          <header className="sticky top-0 z-30 flex h-17 items-center justify-between border-b border-[#e1e6ef] bg-white/90 px-5 backdrop-blur-xl lg:px-8">
            <div className="flex items-center gap-3">
              <button className="lg:hidden" onClick={() => setOpen(true)}>
                <Menu className="size-5" />
              </button>
              <div className="hidden h-10 w-64 items-center gap-2 rounded-xl bg-[#f3f6fa] px-3 text-sm text-[#8792a5] md:flex">
                <Search className="size-4" /> Buscar na plataforma
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="hidden text-right sm:block">
                <span className="block text-xs font-semibold text-[#26334b]">
                  {user?.name}
                </span>
                <span className="block text-[10px] text-[#8994a7]">
                  {user?.email}
                </span>
              </span>
              <span className="grid size-9 place-items-center rounded-xl bg-[#eaf1ff] text-xs font-bold text-[#276EF1]">
                {user?.name
                  .split(" ")
                  .map((part) => part[0])
                  .slice(0, 2)
                  .join("")}
              </span>
            </div>
          </header>
          <main className="mx-auto max-w-[1500px] p-5 lg:p-8">
            <Outlet />
          </main>
        </div>
      </div>
    </ToastProvider>
  )
}

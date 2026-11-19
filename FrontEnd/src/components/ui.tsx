import { LoaderCircle, Search, X } from "lucide-react"
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react"

export const cx = (...values: Array<string | false | null | undefined>) =>
  values.filter(Boolean).join(" ")

export function Button({
  className,
  variant = "primary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger"
}) {
  const styles = {
    primary: "bg-[#276EF1] text-white hover:bg-[#1d5fd8] shadow-sm",
    secondary:
      "bg-white text-[#17233d] border border-[#d8deea] hover:border-[#aab7cd] hover:bg-[#f8faff]",
    ghost: "text-[#526078] hover:bg-[#f0f4fb]",
    danger:
      "bg-[#fff1f1] text-[#c93737] border border-[#ffd0d0] hover:bg-[#ffe5e5]",
  }
  return (
    <button
      className={cx(
        "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#276EF1] focus-visible:ring-offset-2",
        styles[variant],
        className,
      )}
      {...props}
    />
  )
}

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cx(
        "h-11 w-full rounded-xl border border-[#d8deea] bg-white px-3.5 text-sm text-[#17233d] outline-none transition placeholder:text-[#8b96aa] focus:border-[#276EF1] focus:ring-3 focus:ring-[#276EF1]/10",
        className,
      )}
      {...props}
    />
  )
}

export function SearchInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="relative">
      <Search className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[#7a869a]" />
      <Input className="pl-10" {...props} />
    </div>
  )
}

export function Select({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cx(
        "h-11 rounded-xl border border-[#d8deea] bg-white px-3.5 text-sm text-[#3f4d65] outline-none focus:border-[#276EF1]",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  )
}

export function Card({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cx(
        "rounded-2xl border border-[#e2e7f0] bg-white shadow-[0_4px_18px_rgba(25,42,70,0.05)]",
        className,
      )}
    >
      {children}
    </div>
  )
}

const statusStyles: Record<string, string> = {
  confirmed: "bg-emerald-50 text-emerald-700",
  refunded: "bg-slate-100 text-slate-600",
  refund_pending: "bg-amber-50 text-amber-700",
  published: "bg-emerald-50 text-emerald-700",
  approved: "bg-emerald-50 text-emerald-700",
  refund_pending: "bg-amber-50 text-amber-700",
  refunded: "bg-slate-100 text-slate-600",
  available: "bg-emerald-50 text-emerald-700",
  pending_payment: "bg-amber-50 text-amber-700",
  pending_catalog: "bg-blue-50 text-blue-700",
  pending: "bg-amber-50 text-amber-700",
  draft: "bg-slate-100 text-slate-600",
  waitlisted: "bg-violet-50 text-violet-700",
  declined: "bg-rose-50 text-rose-700",
  expired: "bg-orange-50 text-orange-700",
  cancelled: "bg-slate-100 text-slate-600",
  ineligible: "bg-rose-50 text-rose-700",
}
const labels: Record<string, string> = {
  confirmed: "Confirmada",
  refunded: "Reembolsado",
  refund_pending: "Reembolso pendente",
  pending_payment: "Pagamento pendente",
  pending_catalog: "Confirmando",
  waitlisted: "Lista de espera",
  cancelled: "Cancelada",
  expired: "Expirada",
  declined: "Recusada",
  published: "Publicado",
  draft: "Rascunho",
  approved: "Aprovado",
  refund_pending: "Estorno pendente",
  refunded: "Estornado",
  pending: "Pendente",
  available: "Disponível",
  ineligible: "Não elegível",
}
export function Badge({
  status,
  children,
}: {
  status?: string
  children?: ReactNode
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold",
        statusStyles[status || ""] || "bg-blue-50 text-blue-700",
      )}
    >
      {children || labels[status || ""] || status}
    </span>
  )
}

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="mb-7 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div>
        {eyebrow && (
          <p className="mb-2 text-xs font-bold uppercase tracking-[.14em] text-[#276EF1]">
            {eyebrow}
          </p>
        )}
        <h1 className="font-display text-3xl font-bold tracking-[-.035em] text-[#14203a] sm:text-4xl">
          {title}
        </h1>
        {description && (
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[#667289]">
            {description}
          </p>
        )}
      </div>
      {action}
    </div>
  )
}

export function LoadingState() {
  return (
    <div className="flex min-h-48 items-center justify-center gap-3 text-sm text-[#667289]">
      <LoaderCircle className="size-5 animate-spin text-[#276EF1]" /> Carregando
      informações…
    </div>
  )
}
export function EmptyState({
  title = "Nenhum resultado",
  description = "Tente ajustar os filtros ou volte mais tarde.",
}: {
  title?: string
  description?: string
}) {
  return (
    <Card className="p-10 text-center">
      <p className="font-semibold text-[#26334b]">{title}</p>
      <p className="mt-1 text-sm text-[#7a869a]">{description}</p>
    </Card>
  )
}
export function ErrorState({ error }: { error: unknown }) {
  return (
    <Card className="border-rose-100 bg-rose-50 p-5 text-sm text-rose-700">
      {error instanceof Error
        ? error.message
        : "Não foi possível carregar os dados."}
    </Card>
  )
}

type Toast = {
  id: number
  message: string
  tone: "success" | "error"
}

const ToastContext = createContext<(
  message: string,
  tone?: Toast["tone"],
) => void>(() => {})
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const add = (message: string, tone: Toast["tone"] = "success") => {
    const item = { id: Date.now(), message, tone }
    setToasts((old) => [...old, item])
    if (tone === "success") {
      setTimeout(
        () => setToasts((old) => old.filter((toast) => toast.id !== item.id)),
        3500,
      )
    }
  }
  return (
    <ToastContext.Provider value={add}>
      {children}
      <div className="fixed inset-x-4 top-5 z-[100] grid justify-items-end gap-2 sm:left-auto sm:right-5">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.tone === "error" ? "alert" : "status"}
            className={cx(
              "flex max-w-sm items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-xl",
              toast.tone === "success"
                ? "border-emerald-200 bg-white text-emerald-800"
                : "border-rose-200 bg-white text-rose-700",
            )}
          >
            <span
              className={cx(
                "size-2 rounded-full",
                toast.tone === "success" ? "bg-emerald-500" : "bg-rose-500",
              )}
            />
            {toast.message}
            <button
              type="button"
              className="shrink-0 rounded p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
              aria-label="Fechar"
              onClick={() =>
                setToasts((old) => old.filter((item) => item.id !== toast.id))
              }
            >
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
export const useToast = () => useContext(ToastContext)

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
}) {
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose()
    window.addEventListener("keydown", close)
    return () => window.removeEventListener("keydown", close)
  }, [onClose])
  if (!open) return null
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-[#0d172a]/45 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <Card className="max-h-[90vh] w-full max-w-lg overflow-auto p-6">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="font-display text-xl font-bold text-[#17233d]">
            {title}
          </h2>
          <button
            className="rounded-lg p-2 hover:bg-slate-100"
            onClick={onClose}
            aria-label="Fechar"
          >
            <X className="size-5" />
          </button>
        </div>
        {children}
      </Card>
    </div>
  )
}

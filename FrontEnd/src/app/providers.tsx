import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query"
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { services } from "@/app/config/services"
import type { RegistrationInput } from "@/services/contracts"
import type { User } from "@/types/domain"

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 20_000, retry: 1 },
    mutations: { retry: false },
  },
})

interface SessionValue {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<User>
  register: (input: RegistrationInput) => Promise<User>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}
const SessionContext = createContext<SessionValue | null>(null)

function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const cache = useQueryClient()
  const refresh = async () => {
    try {
      setUser(await services.identity.getMe())
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void refresh().catch((error) => console.error("Falha ao carregar sessão", error))
  }, [])
  const value = useMemo<SessionValue>(
    () => ({
      user,
      loading,
      login: async (email, password) => {
        const next = await services.identity.login(email, password)
        cache.clear()
        setUser(next)
        return next
      },
      register: async (input) => {
        const next = await services.identity.register(input)
        cache.clear()
        setUser(next)
        return next
      },
      logout: async () => {
        await services.identity.logout()
        setUser(null)
        cache.clear()
      },
      refresh,
    }),
    [user, loading],
  )
  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  )
}

export const useSession = () => {
  const value = useContext(SessionContext)
  if (!value) throw new Error("SessionProvider ausente")
  return value
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider>{children}</SessionProvider>
    </QueryClientProvider>
  )
}

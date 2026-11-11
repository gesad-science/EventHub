import { Link } from "react-router"
import { Button, Card } from "@/components/ui"

export function ForbiddenPage() {
  return (
    <div className="grid min-h-screen place-items-center bg-[#f6f8fc] p-5">
      <Card className="max-w-lg p-10 text-center">
        <span className="text-7xl font-extrabold tracking-tighter text-[#dce6fb]">
          403
        </span>
        <h1 className="mt-3 font-display text-2xl font-bold">
          Acesso não autorizado
        </h1>
        <p className="mt-3 text-sm leading-6 text-[#6f7b90]">
          Seu perfil não possui permissão para acessar esta área. A autorização
          definitiva também será validada pelo backend.
        </p>
        <Link to="/">
          <Button className="mt-6">Voltar ao início</Button>
        </Link>
      </Card>
    </div>
  )
}

export function NotFoundPage() {
  return (
    <div className="grid min-h-screen place-items-center bg-[#f6f8fc] p-5">
      <Card className="max-w-lg p-10 text-center">
        <span className="text-7xl font-extrabold tracking-tighter text-[#dce6fb]">
          404
        </span>
        <h1 className="mt-3 font-display text-2xl font-bold">
          Página não encontrada
        </h1>
        <p className="mt-3 text-sm text-[#6f7b90]">
          O endereço informado não existe ou foi movido.
        </p>
        <Link to="/">
          <Button className="mt-6">Voltar ao início</Button>
        </Link>
      </Card>
    </div>
  )
}

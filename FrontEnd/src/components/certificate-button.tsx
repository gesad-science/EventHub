import { useMutation, useQueryClient } from "@tanstack/react-query"
import { services } from "@/app/config/services"
import { Button, useToast } from "@/components/ui"

export function CertificateButton({ participantId, targetId, enabled }: {
  participantId: string; targetId: string; enabled: boolean
}) {
  const cache = useQueryClient()
  const toast = useToast()
  const certificate = useMutation({
    mutationFn: () => services.certificate.issue({ participantId, targetId }),
    onSuccess: (result) => {
      void cache.invalidateQueries({ queryKey: ["certificates"] })
      toast(result.created
        ? `Certificado emitido para ${result.participantName}.`
        : `Já existe um certificado emitido para ${result.participantName} neste evento ou atividade.`)
    },
    onError: (error) => toast(error.message, "error"),
  })
  return (
    <div>
      <Button variant="secondary" disabled={!enabled || certificate.isPending} onClick={() => certificate.mutate()}>
        {certificate.isPending ? "Emitindo..." : "Certificado"}
      </Button>
    </div>
  )
}

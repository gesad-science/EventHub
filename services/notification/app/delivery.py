import html
import logging
import smtplib
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from email.message import EmailMessage
from email.utils import formatdate
from urllib.parse import quote

from sqlalchemy import Engine, text

from app.config import Settings

logger = logging.getLogger("notification.delivery")

SUBJECTS = {
    "registration.confirmed": "Inscrição confirmada",
    "registration.cancelled": "Inscrição cancelada",
    "registration.expired": "Reserva expirada",
    "registration.declined": "Inscrição não confirmada",
    "registration.waitlisted": "Entrada na lista de espera",
    "registration.promoted": "Vaga disponível: promoção da lista de espera",
    "registration.payment.requested": "Pagamento pendente",
    "payment.confirmed": "Pagamento aprovado",
    "payment.declined": "Pagamento recusado",
    "payment.refunded": "Pagamento reembolsado",
    "certificate.issued": "Certificado emitido",
    "certificate.deleted": "Certificado removido",
    "attendance.checked_in": "Presença registrada",
    "catalog.event.cancelled": "Evento cancelado",
}
DESCRIPTIONS = {
    "registration.confirmed": "Sua inscrição foi confirmada.",
    "registration.cancelled": "Sua inscrição foi cancelada. Eventuais reembolsos serão informados separadamente.",
    "registration.expired": "O prazo da reserva terminou e a vaga foi liberada.",
    "registration.declined": "Não foi possível confirmar sua inscrição. Consulte o status no EventHub.",
    "registration.waitlisted": "Você está na lista de espera. Avisaremos quando houver uma vaga.",
    "registration.promoted": "Você saiu da lista de espera. A inscrição ainda depende de confirmação e, se aplicável, pagamento.",
    "registration.payment.requested": "Sua vaga está reservada e aguarda pagamento. A reserva não equivale a uma confirmação e expira se o pagamento não for concluído no prazo.",
    "payment.confirmed": "O pagamento foi aprovado. A confirmação da inscrição será informada separadamente.",
    "payment.declined": "O pagamento foi recusado. Consulte sua inscrição para mais informações.",
    "payment.refunded": "O reembolso integral do pagamento foi confirmado.",
    "certificate.issued": "Seu certificado está disponível na área de certificados do EventHub.",
    "certificate.deleted": "Seu certificado foi removido e o código anterior deixou de ser válido. Uma nova emissão pode ser solicitada conforme as regras de elegibilidade.",
    "attendance.checked_in": "Seu check-in foi registrado com sucesso.",
    "catalog.event.cancelled": "O evento foi cancelado pelo organizador. Consulte suas inscrições. Reembolsos, quando aplicáveis, serão informados separadamente.",
}


def render_message(settings: Settings, job: dict, recipient: dict) -> EmailMessage:
    kind = job["type"]
    title = " ".join(recipient["title"].splitlines())
    body = f"Olá, {recipient['name']}!\n\n{DESCRIPTIONS[kind]}\n\nEvento/atividade: {recipient['title']}"
    if kind.startswith("payment.") or kind == "registration.payment.requested":
        amount = f"{Decimal(job['payload']['amountCents']) / 100:.2f}".replace(".", ",")
        body += f"\nValor: R$ {amount}"
    if kind == "registration.payment.requested" and job["payload"].get("checkoutUrl"):
        body += f"\nPagar: {job['payload']['checkoutUrl']}"
    app_url = str(settings.public_app_url).rstrip("/")
    if kind == "certificate.issued":
        code = quote(job["payload"]["code"], safe="")
        gateway = str(settings.public_gateway_url).rstrip("/")
        body += f"\n\nCertificados: {app_url}/app/certificados"
        body += f"\nValidação pública: {gateway}/api/v1/public/certificates/validate/{code}"
    else:
        body += f"\n\nMinhas inscrições: {app_url}/app/inscricoes"
    body += "\n\nEventHub\nMensagem automática; não responda a este e-mail."
    message = EmailMessage()
    message["From"] = str(settings.smtp_from)
    message["To"] = recipient["email"]
    message["Subject"] = f"EventHub - {SUBJECTS[kind]}: {title}"
    message["Date"] = formatdate(localtime=False)
    message["Message-ID"] = f"<{job['id']}@eventhub.local>"
    message["X-EventHub-Notification-Id"] = str(job["id"])
    message["X-EventHub-Event-Type"] = kind
    message.set_content(body, charset="utf-8")
    message.add_alternative("<html><body>" + "".join(
        f"<p>{html.escape(paragraph).replace(chr(10), '<br>')}</p>" for paragraph in body.split("\n\n")
    ) + "</body></html>", subtype="html", charset="utf-8")
    return message


class SmtpSender:
    def __init__(self, settings: Settings):
        self.settings = settings

    def send(self, message: EmailMessage) -> None:
        with smtplib.SMTP(self.settings.smtp_host, self.settings.smtp_port,
                          timeout=self.settings.smtp_timeout_seconds) as smtp:
            refused = smtp.send_message(message)
            if refused:
                raise smtplib.SMTPRecipientsRefused(refused)


class Delivery:
    def __init__(self, engine: Engine, settings: Settings, sender: SmtpSender):
        self.engine = engine
        self.settings = settings
        self.sender = sender

    def deliver_one(self) -> bool:
        with self.engine.begin() as db:
            row = db.execute(text("""
                SELECT * FROM notifications WHERE sent_at IS NULL AND next_attempt_at<=now()
                ORDER BY next_attempt_at, created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
            """)).mappings().first()
            if row is None:
                return False
            job = dict(row)
            recipient = db.execute(text("""
                SELECT p.email, p.name, coalesce(:title, t.title) AS title
                FROM profiles p
                LEFT JOIN registrations r ON r.id=:registration
                LEFT JOIN targets t ON t.id=coalesce(:target, r.target_id)
                WHERE p.id=coalesce(:participant, r.participant_id)
            """), dict(title=job["payload"].get("title"), registration=job["registration_id"],
                       target=job["target_id"], participant=job["participant_id"])).mappings().first()
            if recipient is None or recipient["title"] is None:
                logger.warning("Notificacao %s aguarda perfil/inscricao/catalogo", job["id"])
                db.execute(text("""
                    UPDATE notifications SET status='waiting', last_error='Aguardando perfil/inscricao/catalogo',
                      next_attempt_at=now()+interval '5 seconds' WHERE id=:id
                """), {"id": job["id"]})
                return True
            message = render_message(self.settings, job, dict(recipient))
            try:
                self.sender.send(message)
            except (OSError, smtplib.SMTPException) as error:
                attempts = job["attempts"] + 1
                delay = min(300, 2 ** min(attempts, 9))
                logger.exception("Falha SMTP na notificacao %s; tentativa %d, retry em %ds",
                                 job["id"], attempts, delay)
                db.execute(text("""
                    UPDATE notifications SET status='retry', attempts=:attempts, last_error=:error,
                      next_attempt_at=:next WHERE id=:id
                """), dict(id=job["id"], attempts=attempts, error=type(error).__name__,
                           next=datetime.now(timezone.utc) + timedelta(seconds=delay)))
            else:
                db.execute(text("""
                    UPDATE notifications SET status='sent', sent_at=now(), attempts=attempts+1,
                      last_error=NULL WHERE id=:id
                """), {"id": job["id"]})
                logger.info("Notificacao %s enviada (%s)", job["id"], job["type"])
        return True

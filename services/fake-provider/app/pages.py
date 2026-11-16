"""Páginas HTML do checkout hospedado. Todo valor dinâmico passa por html.escape."""

from html import escape

from .store import Checkout

STYLE = """
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
background:#f3f5f9;color:#1d2433;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;border:1px solid #e3e7ee;border-radius:16px;padding:32px;width:min(420px,92vw);
box-shadow:0 12px 30px rgba(30,56,94,.08)}
.brand{font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#276ef1}
h1{font-size:22px;margin:8px 0 4px}.muted{color:#6b778c;font-size:14px;margin:0}
.amount{font-size:32px;font-weight:700;margin:20px 0}
label{display:block;font-size:13px;font-weight:600;margin:16px 0 6px}
input{width:100%;padding:12px;border:1px solid #cdd5e1;border-radius:10px;font-size:16px;font-family:inherit}
button,.button{display:block;width:100%;margin-top:22px;padding:13px;border:0;border-radius:10px;
background:#276ef1;color:#fff;font-size:16px;font-weight:600;text-align:center;text-decoration:none;cursor:pointer}
.hint{margin-top:18px;padding:12px;border-radius:10px;background:#f6f8fb;font-size:13px;color:#4a5568;line-height:1.6}
.error{margin-top:16px;padding:12px;border-radius:10px;background:#fdecee;color:#b42335;font-size:14px}
.status{font-size:44px;line-height:1;margin-bottom:8px}
code{font-family:ui-monospace,monospace}
"""

STATUS_TEXT = {
    "approved": ("✅", "Pagamento aprovado", "A confirmação da inscrição chega em instantes."),
    "declined": ("❌", "Pagamento recusado", "O cartão foi recusado. A reserva será liberada."),
    "processing": ("⏳", "Pagamento em processamento", "O provedor ainda não respondeu."),
    "cancelled": ("🚫", "Checkout cancelado", "Esta cobrança foi cancelada pelo EventHub."),
    "expired": ("⌛", "Checkout expirado", "O prazo para pagar esta reserva acabou."),
    "refunded": ("↩️", "Pagamento estornado", "O valor foi devolvido."),
}


def money(cents: int, currency: str) -> str:
    value = f"{cents / 100:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"R$ {value}" if currency == "BRL" else f"{currency} {value}"


def _page(title: str, body: str) -> str:
    return (
        f'<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">'
        f'<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{escape(title)}</title><style>{STYLE}</style></head><body><main>{body}</main></body></html>"
    )


def checkout_page(checkout: Checkout, *, error: str | None = None, card_number: str = "", holder: str = "") -> str:
    description = escape(checkout.description or "Inscrição em atividade")
    error_html = f'<div class="error">{escape(error)}</div>' if error else ""
    return _page(
        "Pagamento — FakePay",
        f"""
        <div class="brand">FakePay · provedor simulado</div>
        <h1>{description}</h1>
        <p class="muted">Pagamento para EventHub · referência {escape(checkout.reference)}</p>
        <div class="amount">{escape(money(checkout.amount_cents, checkout.currency))}</div>
        <form method="post" autocomplete="off">
          <label for="card_number">Número do cartão</label>
          <input id="card_number" name="card_number" inputmode="numeric" placeholder="4242 4242 4242 4242"
                 value="{escape(card_number)}" required>
          <label for="holder">Nome impresso no cartão</label>
          <input id="holder" name="holder" placeholder="Maria da Silva" value="{escape(holder)}">
          {error_html}
          <button type="submit">Pagar</button>
        </form>
        <div class="hint">Cartões de teste:<br>
          <code>4242 4242 4242 4242</code> aprova<br>
          <code>1111 1111 1111 1111</code> recusa</div>
        """,
    )


def status_page(checkout: Checkout) -> str:
    icon, title, text = STATUS_TEXT.get(checkout.status, ("ℹ️", checkout.status, ""))
    return _page(
        f"{title} — FakePay",
        f"""
        <div class="brand">FakePay · provedor simulado</div>
        <div class="status">{icon}</div>
        <h1>{escape(title)}</h1>
        <p class="muted">{escape(text)}</p>
        <div class="amount">{escape(money(checkout.amount_cents, checkout.currency))}</div>
        <a class="button" href="{escape(checkout.return_url, quote=True)}">Voltar para o EventHub</a>
        """,
    )


def not_found_page() -> str:
    return _page("Checkout não encontrado — FakePay", '<div class="brand">FakePay</div><h1>Checkout não encontrado</h1>')

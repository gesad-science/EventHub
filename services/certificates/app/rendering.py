"""Geração da imagem do certificado (PNG) com Pillow."""
from __future__ import annotations

import io
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from zoneinfo import ZoneInfo

from PIL import Image, ImageDraw, ImageFont

FONT_DIRS = ("/usr/share/fonts/truetype/dejavu",)
LOCAL_TZ = ZoneInfo("America/Sao_Paulo")


@dataclass(frozen=True)
class CertificateContent:
    participant_name: str
    title: str
    kind: str  # "event" | "activity"
    event_title: str | None
    ended_at: datetime
    issued_at: datetime
    code: str
    validation_url: str


class CertificateRenderer(ABC):
    media_type: str

    @abstractmethod
    def render(self, content: CertificateContent) -> bytes: ...


class FontProvider:
    """Carrega DejaVu (instalada na imagem Docker) ou a fonte embutida do Pillow."""

    @staticmethod
    @lru_cache(maxsize=32)
    def get(size: int, bold: bool = False, serif: bool = False) -> ImageFont.FreeTypeFont:
        family = "DejaVuSerif" if serif else "DejaVuSans"
        name = f"{family}-Bold.ttf" if bold else f"{family}.ttf"
        for directory in FONT_DIRS:
            try:
                return ImageFont.truetype(f"{directory}/{name}", size)
            except OSError:
                continue
        return ImageFont.load_default(size)


class PillowCertificateRenderer(CertificateRenderer):
    media_type = "image/png"
    WIDTH, HEIGHT = 1600, 1131  # proporção A4 paisagem
    MARGIN = 70
    NAVY = (24, 46, 94)
    GOLD = (184, 145, 64)
    INK = (40, 44, 52)
    MUTED = (110, 116, 128)
    PAPER = (252, 250, 244)

    def __init__(self, fonts: FontProvider | None = None):
        self.fonts = fonts or FontProvider()

    def render(self, content: CertificateContent) -> bytes:
        image = Image.new("RGB", (self.WIDTH, self.HEIGHT), self.PAPER)
        draw = ImageDraw.Draw(image)
        self._frame(draw)
        center = self.WIDTH // 2

        draw.text((center, 150), "EVENTHUB", font=self.fonts.get(30, bold=True),
                  fill=self.GOLD, anchor="mm")
        draw.text((center, 240), "CERTIFICADO", font=self.fonts.get(96, bold=True, serif=True),
                  fill=self.NAVY, anchor="mm")
        draw.text((center, 315), "DE PARTICIPAÇÃO", font=self.fonts.get(30),
                  fill=self.MUTED, anchor="mm")
        draw.text((center, 410), "Certificamos que", font=self.fonts.get(34), fill=self.INK, anchor="mm")

        name_font = self._fit(draw, content.participant_name, max_size=78, min_size=36,
                              width=self.WIDTH - 4 * self.MARGIN, bold=True, serif=True)
        draw.text((center, 500), content.participant_name, font=name_font, fill=self.NAVY, anchor="mm")
        draw.line([(center - 420, 555), (center + 420, 555)], fill=self.GOLD, width=3)

        y = 625
        for line in self._wrap(draw, self._description(content), self.fonts.get(34), self.WIDTH - 5 * self.MARGIN):
            draw.text((center, y), line, font=self.fonts.get(34), fill=self.INK, anchor="mm")
            y += 50

        issued = content.issued_at.astimezone(LOCAL_TZ).strftime("%d/%m/%Y")
        draw.text((center, 870), f"Emitido em {issued}", font=self.fonts.get(26), fill=self.MUTED, anchor="mm")
        draw.text((center, 940), "Código de autenticação", font=self.fonts.get(24), fill=self.MUTED, anchor="mm")
        draw.text((center, 985), content.code, font=self.fonts.get(44, bold=True), fill=self.NAVY, anchor="mm")
        draw.text((center, 1040), f"Valide em {content.validation_url}", font=self.fonts.get(20),
                  fill=self.MUTED, anchor="mm")

        buffer = io.BytesIO()
        image.save(buffer, format="PNG", optimize=True)
        return buffer.getvalue()

    def _frame(self, draw: ImageDraw.ImageDraw) -> None:
        m = self.MARGIN // 2
        draw.rectangle([m, m, self.WIDTH - m, self.HEIGHT - m], outline=self.NAVY, width=10)
        inner = m + 22
        draw.rectangle([inner, inner, self.WIDTH - inner, self.HEIGHT - inner], outline=self.GOLD, width=3)

    @staticmethod
    def _description(content: CertificateContent) -> str:
        ended = content.ended_at.astimezone(LOCAL_TZ).strftime("%d/%m/%Y")
        if content.kind == "activity":
            event = f" do evento “{content.event_title}”" if content.event_title else ""
            return f"participou da atividade “{content.title}”{event}, concluída em {ended}."
        return f"participou do evento “{content.title}”, concluído em {ended}."

    def _fit(self, draw, text: str, max_size: int, min_size: int, width: int, **style):
        for size in range(max_size, min_size - 1, -2):
            font = self.fonts.get(size, **style)
            if draw.textlength(text, font=font) <= width:
                return font
        return self.fonts.get(min_size, **style)

    @staticmethod
    def _wrap(draw, text: str, font, width: int) -> list[str]:
        lines, current = [], ""
        for word in text.split():
            candidate = f"{current} {word}".strip()
            if draw.textlength(candidate, font=font) <= width or not current:
                current = candidate
            else:
                lines.append(current)
                current = word
        if current:
            lines.append(current)
        return lines[:4]

"""API do comparador de preços (esqueleto)."""
from fastapi import FastAPI

app = FastAPI(title="Comparador de Preços")


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}

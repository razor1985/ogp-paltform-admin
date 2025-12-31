export function ok(res, data) {
  res.status(200).json({ ok: true, data });
}

export function badRequest(res, message) {
  res.status(400).json({ ok: false, error: message });
}

export function notFound(res, message) {
  res.status(404).json({ ok: false, error: message });
}

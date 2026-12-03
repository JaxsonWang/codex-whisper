export function normalizeModel(model) {
  return typeof model === 'string' ? model.trim().toLowerCase() : '';
}

// Strips optional provider namespace prefixes such as "google/gemini-2.5-pro" -> "gemini-2.5-pro".
export function modelSlug(model) {
  const normalized = normalizeModel(model);
  const slashIndex = normalized.lastIndexOf('/');
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

// Matches OpenAI native model families (gpt-*, codex-*, o1/o3/o4...).
export function isGptModel(model) {
  const slug = modelSlug(model);
  return Boolean(slug) && (
    slug.startsWith('gpt')
    || slug.startsWith('codex-')
    || /^o\d/.test(slug)
  );
}

export function isNonGptModel(model) {
  const slug = modelSlug(model);
  return Boolean(slug) && !isGptModel(slug);
}

export function validateFixtureMigrations(entries) {
  if (!Array.isArray(entries) || entries.length !== 76 || entries.some((entry, index) =>
    !entry || entry.idx !== index || typeof entry.tag !== 'string' ||
    !entry.tag.startsWith(`${String(index).padStart(4, '0')}_`) || !/^[a-z0-9_]+$/.test(entry.tag)) ||
    entries[74].tag !== '0074_loss_review' || entries[75].tag !== '0075_loss_review_kanban_provenance') {
    throw new Error('Requires reviewed migrations 0 through 75 including Loss Review')
  }
  return entries
}

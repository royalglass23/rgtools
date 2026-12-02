// Column order from the saved RG-03 Board 6 producer, not a new analysis model.
export const BOARD6_COLUMNS = ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort',
  'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step'] as const

export interface Board6Display {
  sourceAsOf: string
  cells: [string, string, string, string, string, string, string, string, string, string]
}

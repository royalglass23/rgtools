import { syncProposalPilotEngagement } from '../modules/quote-tracker/proposal-pilot-note'

if (process.argv.length !== 3 || process.argv[2] !== '--apply-r260208') {
  console.error('Re-run with --apply-r260208 to sync the one authorised pilot note.')
  process.exitCode = 1
} else syncProposalPilotEngagement().then(
  result => console.log(`R260208 internal proposal engagement: ${result.status}`),
  () => {
    console.error('R260208 internal proposal engagement sync failed.')
    process.exitCode = 1
  },
)

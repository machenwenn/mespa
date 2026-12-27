import { NextResponse } from 'next/server'

import { healthPayload } from '../../../lib/sante'

export const dynamic = 'force-dynamic'

export function GET() {
  return NextResponse.json(healthPayload(new Date()))
}

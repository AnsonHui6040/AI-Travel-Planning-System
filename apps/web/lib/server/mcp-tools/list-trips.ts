import type { McpSession } from "./types";

export interface McpTripRow {
  id: string;
  name: string;
  destination: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  role: string;
}

interface MemberTripRow {
  role: string;
  trips: Omit<McpTripRow, "role"> | Array<Omit<McpTripRow, "role">> | null;
}

export async function listTripsForMcp(session: McpSession, userId: string): Promise<McpTripRow[]> {
  const { data, error } = await session
    .from("trip_members")
    .select("role, trips(id, name, destination, start_date, end_date, status)")
    .eq("user_id", userId);
  if (error) throw new Error("讀取行程失敗");
  const rows: McpTripRow[] = [];
  for (const member of (data ?? []) as MemberTripRow[]) {
    const trip = Array.isArray(member.trips) ? member.trips[0] : member.trips;
    if (!trip) continue;
    rows.push({
      id: trip.id,
      name: trip.name,
      destination: trip.destination,
      start_date: trip.start_date,
      end_date: trip.end_date,
      status: trip.status,
      role: member.role,
    });
  }
  return rows;
}

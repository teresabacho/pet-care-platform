import { apiClient } from './api'
import type {
  WalkSegmentStatus,
  TrackingSessionStatus,
  ToiletEventDto,
  CreateToiletEventRequest,
  CreateToiletFromStopDto,
  SegmentStopsDto,
  TrackPointSource,
} from '@pet-care/shared'

export interface TrackingSession {
  id: string
  bookingId: string
  status: TrackingSessionStatus
  startedAt: string
  endedAt: string | null
  segments?: WalkSegment[]
}

export interface WalkSegment {
  id: string
  sessionId: string
  status: WalkSegmentStatus
  startedAt: string
  endedAt: string | null
  // Length of the main source's line (set when the walk ends).
  distanceMeters: number | null
  // Which source counts as the walk: tracker > phone > browser (set when the walk ends).
  mainSource?: TrackPointSource | null
  // Length of every source's line in meters (set when the walk ends).
  distanceBySource?: Partial<Record<TrackPointSource, number>> | null
}

export interface TrackPoint {
  id: string
  sessionId: string
  walkSegmentId: string | null
  lat: number
  lng: number
  altitude: number | null
  speed: number | null
  timestamp: string
  source: TrackPointSource
}

export const trackingService = {
  async getSessionByBookingId(bookingId: string): Promise<TrackingSession | null> {
    try {
      const { data } = await apiClient.get<{
        session: TrackingSession
        segments: WalkSegment[]
      }>(`/tracking/sessions/booking/${bookingId}`)
      return { ...data.session, segments: data.segments }
    } catch {
      return null
    }
  },

  async startWalkSegment(sessionId: string): Promise<WalkSegment> {
    const { data } = await apiClient.post<WalkSegment>(
      `/tracking/sessions/${sessionId}/walk-segments`,
    )
    return data
  },

  async completeWalkSegment(segmentId: string): Promise<WalkSegment> {
    const { data } = await apiClient.patch<WalkSegment>(
      `/tracking/walk-segments/${segmentId}/complete`,
    )
    return data
  },

  async createToiletEvent(
    sessionId: string,
    body: CreateToiletEventRequest,
  ): Promise<ToiletEventDto> {
    const { data } = await apiClient.post<ToiletEventDto>(
      `/tracking/sessions/${sessionId}/toilet-events`,
      body,
    )
    return data
  },

  /** OI-154: stops of a finished walk (sitter may mark one as «туалет» for 24 h). */
  async getSegmentStops(segmentId: string): Promise<SegmentStopsDto> {
    const { data } = await apiClient.get<SegmentStopsDto>(`/tracking/segments/${segmentId}/stops`)
    return data
  },

  async markToiletAtStop(segmentId: string, stopStartTime: string): Promise<ToiletEventDto> {
    const body: CreateToiletFromStopDto = { stopStartTime }
    const { data } = await apiClient.post<ToiletEventDto>(
      `/tracking/segments/${segmentId}/toilet-events/from-stop`,
      body,
    )
    return data
  },

  async undoToiletAtStop(segmentId: string, eventId: string): Promise<void> {
    await apiClient.delete(`/tracking/segments/${segmentId}/toilet-events/${eventId}`)
  },

  /** OI-191: «туалет» events of one walk only (from its start), for the live counter. */
  async getSegmentToiletEvents(segmentId: string): Promise<ToiletEventDto[]> {
    const { data } = await apiClient.get<ToiletEventDto[]>(
      `/tracking/segments/${segmentId}/toilet-events`,
    )
    return data
  },

  async getPoints(
    sessionId: string,
    segmentId?: string,
  ): Promise<TrackPoint[]> {
    const params = segmentId ? { segmentId } : undefined
    const { data } = await apiClient.get<TrackPoint[]>(
      `/tracking/sessions/${sessionId}/points`,
      { params },
    )
    return data
  },
}

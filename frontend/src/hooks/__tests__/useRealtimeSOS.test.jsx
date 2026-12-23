import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { makeAuth, CARETAKER, PATIENT } from '../../test/renderWithProviders'
import { useRealtimeSOS } from '../useRealtimeSOS'

let auth
vi.mock('../useAuth', () => ({ useAuth: () => auth }))

/** A Supabase stand-in that records subscriptions and can deliver a row. */
function fakeSupabase() {
    const channels = []
    return {
        channels,
        channel: vi.fn((name) => {
            const channel = {
                name,
                on: vi.fn((type, filter, handler) => {
                    Object.assign(channel, { type, filter, deliver: row => handler({ new: row }) })
                    return channel
                }),
                subscribe: vi.fn((onStatus) => { channel.status = onStatus; return channel })
            }
            channels.push(channel)
            return channel
        }),
        removeChannel: vi.fn()
    }
}

const ROW = { id: 'sos-1', patient_id: 'patient-1', location: null, message: 'help' }

describe('useRealtimeSOS', () => {
    let supabase
    beforeEach(() => {
        supabase = fakeSupabase()
        auth = makeAuth({ ...CARETAKER, supabase })
    })

    it('listens only to rows the caretaker may read, never to an open channel', () => {
        renderHook(() => useRealtimeSOS())

        expect(supabase.channels).toHaveLength(1)
        expect(supabase.channels[0].type).toBe('postgres_changes')
        expect(supabase.channels[0].filter).toMatchObject({ event: 'INSERT', table: 'sos_alerts' })
    })

    it('tells the dashboard who needs help, once per alert', () => {
        const onNewAlert = vi.fn()
        const { result } = renderHook(() => useRealtimeSOS({
            onNewAlert, patientName: id => ({ 'patient-1': 'Kamala' })[id]
        }))

        act(() => { supabase.channels[0].deliver(ROW); supabase.channels[0].deliver(ROW) })

        expect(onNewAlert).toHaveBeenCalledTimes(1)
        expect(onNewAlert.mock.calls[0][0]).toMatchObject({ alert_id: 'sos-1', patient_name: 'Kamala' })
        expect(result.current.alertCount).toBe(1)
    })

    it('stays subscribed, with the new names, when the patient list arrives late', () => {
        const onNewAlert = vi.fn()
        const { rerender } = renderHook(
            ({ names }) => useRealtimeSOS({ onNewAlert, patientName: id => names[id] }),
            { initialProps: { names: {} } }
        )
        rerender({ names: { 'patient-1': 'Kamala' } })
        act(() => supabase.channels[0].deliver(ROW))

        expect(supabase.channels).toHaveLength(1)
        expect(supabase.removeChannel).not.toHaveBeenCalled()
        expect(onNewAlert.mock.calls[0][0].patient_name).toBe('Kamala')
    })

    it('reports whether the connection is live', () => {
        const { result } = renderHook(() => useRealtimeSOS())
        expect(result.current.connected).toBe(false)
        act(() => supabase.channels[0].status('SUBSCRIBED'))
        expect(result.current.connected).toBe(true)
        act(() => supabase.channels[0].status('CHANNEL_ERROR'))
        expect(result.current.connected).toBe(false)
    })

    it('does nothing for a patient', () => {
        auth = makeAuth({ ...PATIENT, supabase })
        renderHook(() => useRealtimeSOS())
        expect(supabase.channel).not.toHaveBeenCalled()
    })
})

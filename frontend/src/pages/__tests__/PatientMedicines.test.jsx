import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { makeAuth, PATIENT } from '../../test/renderWithProviders'

const schedule = vi.fn()
const sendSos = vi.fn()

vi.mock('../../services/api', () => ({
    api: {
        medications: { schedule: (...a) => schedule(...a), record: vi.fn() },
        sos: { send: (...a) => sendSos(...a) }
    },
    recordActivity: vi.fn()
}))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => makeAuth(PATIENT) }))
vi.mock('../../hooks/usePatientLocation', () => ({ usePatientLocation: () => {} }))
vi.mock('../../components/Saathi', () => ({ default: () => null }))

import Medicines from '../Medicines'
import PatientHome from '../PatientHome'

const slot = (scheduled_time, state) => ({
    medication_id: 'med-1', name: 'Donepezil', dosage: '1 tablet', instructions: null,
    scheduled_time, state, taken_at: null
})

const show = async (Page) => {
    render(<MemoryRouter><Page /></MemoryRouter>)
    await act(async () => {})
}

beforeEach(() => {
    schedule.mockReset()
    sendSos.mockReset().mockResolvedValue({ delivered: true, message: 'sent' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('My medicines when the list cannot be loaded', () => {
    it('says so instead of saying there are no medicines', async () => {
        schedule.mockRejectedValue(new Error('offline'))
        await show(Medicines)

        expect(screen.getByRole('alert')).toHaveTextContent(/could not load your medicines/i)
        expect(screen.queryByText(/no medicines yet/i)).not.toBeInTheDocument()
    })

    it('shows the list after trying again', async () => {
        schedule.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ slots: [slot('20:00', 'upcoming')] })
        await show(Medicines)
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /try again/i })) })

        expect(screen.getByText('Donepezil')).toBeInTheDocument()
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('keeps the last list on screen when a later check fails', async () => {
        vi.useFakeTimers()
        schedule.mockResolvedValueOnce({ slots: [slot('20:00', 'upcoming')] }).mockRejectedValue(new Error('offline'))
        await show(Medicines)
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })

        expect(screen.getByText('Donepezil')).toBeInTheDocument()
        expect(screen.getByRole('alert')).toHaveTextContent(/may be out of date/i)
    })

    it('still says there are none when there really are none', async () => {
        schedule.mockResolvedValue({ slots: [] })
        await show(Medicines)
        expect(screen.getByText(/no medicines yet/i)).toBeInTheDocument()
    })
})

describe('the medicine line on the home screen', () => {
    it('does not reassure anyone while an earlier dose is unmarked', async () => {
        schedule.mockResolvedValue({ slots: [slot('08:00', 'missed'), slot('12:00', 'taken')] })
        await show(PatientHome)

        expect(screen.queryByText(/you have taken your medicine today/i)).not.toBeInTheDocument()
        expect(screen.getByText(/8:00 in the morning is not marked as taken/i)).toBeInTheDocument()
    })

    it('still says it when nothing was missed', async () => {
        schedule.mockResolvedValue({ slots: [slot('08:00', 'taken'), slot('20:00', 'upcoming')] })
        await show(PatientHome)
        expect(screen.getByText(/you have taken your medicine today/i)).toBeInTheDocument()
    })
})

describe('calling for help while the browser asks about location', () => {
    it('sends the alert without a location when the question goes unanswered', async () => {
        vi.useFakeTimers()
        schedule.mockResolvedValue({ slots: [] })
        vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: vi.fn() } })
        await show(PatientHome)

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /send an alert to your caretaker/i })) })
        expect(sendSos).not.toHaveBeenCalled()
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })

        expect(sendSos).toHaveBeenCalledWith(null, expect.any(String))
        vi.unstubAllGlobals()
    })
})

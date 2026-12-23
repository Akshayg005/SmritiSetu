import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuth } from './useAuth'

/**
 * Custom hook for real-time SOS alert notifications.
 * Caretakers subscribe to new rows in sos_alerts through Supabase Realtime.
 * Includes browser notification support and audio alerts.
 *
 * `patientName(patientId)` supplies the name to show: a row carries only the id.
 */
export function useRealtimeSOS({ onNewAlert, patientName, enabled = true } = {}) {
    const { supabase, user, profile } = useAuth()
    const [alerts, setAlerts] = useState([])
    const [connected, setConnected] = useState(false)
    const audioRef = useRef(null)

    // Request notification permission on mount
    useEffect(() => {
        if (enabled && profile?.role === 'caretaker' && 'Notification' in window) {
            if (Notification.permission === 'default') {
                Notification.requestPermission()
            }
        }
    }, [enabled, profile?.role])

    // Create audio element for alert sound
    useEffect(() => {
        audioRef.current = new Audio()
        // Use a data URI for a simple alert beep — no external dependency
        audioRef.current.src = 'data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdH2FjI+OjYqHhIN/e3Z0cnBwcHJzdXh8gIOGiIqLi4qIhYJ+eXRwbGlnamxvc3h9gYWIiouLioiGg398d3NvbGppa21xdXp/g4eKjIyLi4iGg398d3NvbGppaWxxdXp+g4eKjIyLi4mGhIB8eHRwbWppaWxxdXp+g4eKjIyLi4mHhIB9eHRwbGppaW1xdXl+goaJi4yLi4mHhIF9eXVxbWtqam1xdXl+goaJi4yLi4mHhIF9eXVxbWtqam1xdXl+goaJi4yLi4mHhIF9eXVxbWtqam1xdXl+goaJi4yLi4mHhIF9'

        return () => {
            if (audioRef.current) {
                audioRef.current.pause()
                audioRef.current = null
            }
        }
    }, [])

    const showBrowserNotification = useCallback((alert) => {
        if ('Notification' in window && Notification.permission === 'granted') {
            const notification = new Notification('🚨 SOS Alert — SmritiSetu', {
                body: `${alert.patient_name || 'Patient'} needs help! ${alert.location ? 'Location available.' : 'No location available.'}`,
                icon: '/favicon.ico',
                tag: `sos-${alert.alert_id}`,
                requireInteraction: true
            })

            notification.onclick = () => {
                window.focus()
                notification.close()
            }
        }
    }, [])

    const playAlertSound = useCallback(() => {
        if (audioRef.current) {
            audioRef.current.currentTime = 0
            audioRef.current.play().catch(() => {
                // Autoplay blocked — that's okay
            })
        }
    }, [])

    // Kept in refs so that a patient list arriving late, or a parent that
    // re-renders, does not tear the subscription down and set it up again.
    const nameOfRef = useRef(patientName)
    const onNewAlertRef = useRef(onNewAlert)
    useEffect(() => {
        nameOfRef.current = patientName
        onNewAlertRef.current = onNewAlert
    }, [patientName, onNewAlert])

    const userId = user?.id
    const isCaretaker = profile?.role === 'caretaker'

    // New rows in sos_alerts. Realtime applies the table's access rules to each
    // subscriber, so a caretaker hears about their own patients and no one else.
    useEffect(() => {
        if (!enabled || !supabase || !userId || !isCaretaker) {
            return
        }

        const seen = new Set()

        const channel = supabase
            .channel('sos-db-changes')
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'sos_alerts'
                },
                (payload) => {
                    const row = payload.new
                    if (seen.has(row.id)) return
                    seen.add(row.id)

                    const alert = {
                        ...row,
                        alert_id: row.id,
                        patient_name: nameOfRef.current?.(row.patient_id) || null
                    }

                    setAlerts(prev => [alert, ...prev])
                    showBrowserNotification(alert)
                    playAlertSound()
                    onNewAlertRef.current?.(alert)
                }
            )
            .subscribe((status) => {
                setConnected(status === 'SUBSCRIBED')
            })

        return () => {
            supabase.removeChannel(channel)
            setConnected(false)
        }
    }, [enabled, supabase, userId, isCaretaker, showBrowserNotification, playAlertSound])

    const clearAlert = useCallback((alertId) => {
        setAlerts(prev => prev.filter(a => (a.alert_id || a.id) !== alertId))
    }, [])

    const clearAll = useCallback(() => {
        setAlerts([])
    }, [])

    return {
        alerts,
        connected,
        clearAlert,
        clearAll,
        hasAlerts: alerts.length > 0,
        alertCount: alerts.length
    }
}

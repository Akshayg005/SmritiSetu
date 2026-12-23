/**
 * The marker that ties an automatic reminder to its medicine.
 *
 * It is kept in `notes`, which is also the text a device reads aloud after the
 * title, so it has to be taken out of everything that leaves the API.
 */
const MED_REMINDER_TAG = '[Medication reminder]';

/** The `notes` value of a reminder created from this medicine. */
const medicationReminderNote = (medicationId) => `${MED_REMINDER_TAG} med:${medicationId}`;

/** A reminder as clients should see it, without the marker. */
const forClient = (reminder) => (
    reminder?.notes?.startsWith(MED_REMINDER_TAG)
        ? { ...reminder, notes: null }
        : reminder
);

module.exports = { medicationReminderNote, forClient };

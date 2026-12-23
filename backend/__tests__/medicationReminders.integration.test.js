/**
 * The reminders a medicine creates for itself, and the calendar day a schedule
 * belongs to. Exercised through the real app against the in-memory harness.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

// Midday in India, and the same calendar date in UTC.
const NOON = Date.parse('2026-07-27T06:30:00Z');
const TODAY = '2026-07-27';

let now;
let patientToken;
let caretakerToken;

beforeEach(() => {
    now = NOON;
    const RealDate = Date;
    jest.spyOn(global, 'Date').mockImplementation((...args) => new RealDate(...(args.length ? args : [now])));
    global.Date.now = () => now;
    global.Date.parse = RealDate.parse;
    global.Date.UTC = RealDate.UTC;

    mockHarness.reset(fixtures.baseSeed());
    mockHarness.db.medications = [];
    mockHarness.db.reminders = [];
    patientToken = mockHarness.authenticate(fixtures.patient);
    caretakerToken = mockHarness.authenticate(fixtures.caretaker);
});

afterEach(() => jest.restoreAllMocks());

const call = (method, path, token) => request(app)[method](path).set('Authorization', `Bearer ${token}`);

const addMedicine = async (times) => {
    const res = await call('post', '/api/medications', caretakerToken)
        .send({ patient_id: fixtures.PATIENT_ID, name: 'Donepezil', dosage: '1 tablet', times });
    expect(res.status).toBe(201);
    return res.body.medication;
};

const due = (time) => call('get', `/api/reminders/due?date=${TODAY}&now=${time}`, patientToken);
const times = () => mockHarness.rows('reminders').map(r => r.remind_time).sort();

describe('reminders created from a medicine', () => {
    it('are said in plain words, without the marker that ties them to the medicine', async () => {
        const { id } = await addMedicine(['13:00']);
        expect(mockHarness.rows('reminders')[0].notes).toContain(id);

        const spoken = (await due('13:05')).body.reminders;
        expect(spoken).toHaveLength(1);
        expect(spoken[0].title).toMatch(/time for your medicine/i);
        expect(spoken[0].notes).toBeNull();

        const listed = await call('get', `/api/reminders?patient_id=${fixtures.PATIENT_ID}&scope=all`, caretakerToken);
        expect(JSON.stringify(listed.body)).not.toContain('Medication reminder');
    });

    it('leaves a note written by a caretaker alone', async () => {
        await call('post', '/api/reminders', caretakerToken).send({
            patient_id: fixtures.PATIENT_ID, title: 'Deepa is coming', notes: 'She will bring lunch',
            remind_date: TODAY, remind_time: '13:00'
        });
        expect((await due('13:05')).body.reminders[0].notes).toBe('She will bring lunch');
    });

    it('does not announce a dose again because the medicine was edited', async () => {
        const { id } = await addMedicine(['13:00', '20:00']);
        const first = (await due('13:05')).body.reminders[0];
        await call('post', `/api/reminders/${first.id}/announced`, patientToken);

        const res = await call('put', `/api/medications/${id}`, caretakerToken).send({ dosage: '2 tablets' });
        expect(res.status).toBe(200);

        expect((await due('13:10')).body.reminders).toEqual([]);
        // The one still to come carries the new dose.
        expect(times()).toEqual(['13:00', '20:00']);
        expect((await due('20:00')).body.reminders[0].title).toContain('2 tablets');
    });

    it('stops the ones still to come when the medicine is stopped', async () => {
        const { id } = await addMedicine(['13:00', '20:00']);
        await call('delete', `/api/medications/${id}`, caretakerToken);
        expect(times()).toEqual([]);
    });
});

describe('the day a schedule belongs to', () => {
    const stateAt = async (utc, date, clock) => {
        now = Date.parse(utc);
        const res = await call('get', `/api/medications/schedule?date=${date}&now=${clock}`, patientToken);
        return res.body.slots.map(s => s.state);
    };

    beforeEach(() => addMedicine(['20:00']));

    it('is the patient\'s own day west of Greenwich, where UTC is already tomorrow', async () => {
        // 19:00 on the 27th in New York is 23:00 UTC; 20:00 there is the 28th.
        expect(await stateAt('2026-07-28T00:00:00Z', '2026-07-27', '20:00')).toEqual(['due']);
    });

    it('is the patient\'s own day in India, before UTC has caught up', async () => {
        expect(await stateAt('2026-07-27T20:00:00Z', '2026-07-28', '01:30')).toEqual(['upcoming']);
    });

    it('still reports a day that is over everywhere as missed', async () => {
        expect(await stateAt('2026-07-29T12:30:00Z', '2026-07-27', '08:00')).toEqual(['missed']);
    });
});

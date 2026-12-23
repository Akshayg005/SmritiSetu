/**
 * SOS route integration tests.
 *
 * Exercised through the real Express app against the in-memory Supabase
 * harness. sos.test.js checks the 30-second rule on a Map of its own; these
 * check what the route itself answers when a press is repeated, whether by the
 * patient or by the client retrying after a dropped connection.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const CONTACT = '+44 7700 900123';

let now = Date.now();
let broadcast;
let patientToken;
let unassignedToken;

beforeEach(() => {
    // The route remembers recent presses and the limiter allows three a minute.
    // Both outlive a test, so each test starts two minutes after the last.
    now += 2 * 60 * 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const seed = fixtures.baseSeed();
    seed.profiles.find(p => p.id === fixtures.UNASSIGNED_PATIENT_ID).emergency_contact = CONTACT;
    mockHarness.reset(seed);

    broadcast = jest.fn(async () => 'ok');
    mockHarness.supabaseAdmin.channel = () => ({ send: broadcast });
    mockHarness.supabaseAdmin.removeChannel = () => {};

    patientToken = mockHarness.authenticate(fixtures.patient);
    unassignedToken = mockHarness.authenticate(fixtures.unassignedPatient);
});

afterEach(() => jest.restoreAllMocks());

const press = token => request(app)
    .post('/api/sos')
    .set('Authorization', `Bearer ${token}`)
    .send({ location: null, message: 'Emergency SOS triggered' });

describe('POST /api/sos repeated within 30 seconds', () => {
    // The first answer was honest and the repeat was not: it told someone with
    // no caretaker that help was on the way.
    it('gives the same warning again when nobody is assigned', async () => {
        const first = await press(unassignedToken);
        expect(first.status).toBe(201);
        expect(first.body).toMatchObject({
            code: 'SOS_NO_CARETAKER',
            delivered: false,
            emergency_contact: CONTACT
        });

        now += 15 * 1000;
        const again = await press(unassignedToken);

        expect(again.status).toBe(200);
        expect(again.body.message).not.toMatch(/on the way/i);
        expect(again.body.message).toMatch(/nobody is assigned/i);
        expect(again.body).toMatchObject({
            code: 'ALREADY_SENT',
            duplicate: true,
            delivered: false,
            emergency_contact: CONTACT
        });
        expect(mockHarness.rows('sos_alerts')).toHaveLength(1);
    });

    it('still says help is on the way when a caretaker was told', async () => {
        const first = await press(patientToken);
        expect(first.body).toMatchObject({ code: 'SOS_SENT', delivered: true });

        now += 15 * 1000;
        const again = await press(patientToken);

        expect(again.status).toBe(200);
        expect(again.body.message).toMatch(/help is on the way/i);
        expect(again.body).toMatchObject({
            code: 'ALREADY_SENT',
            duplicate: true,
            delivered: true,
            emergency_contact: null
        });
        // One emergency, one alert, however often the button is pressed.
        expect(mockHarness.rows('sos_alerts')).toHaveLength(1);
        expect(broadcast).toHaveBeenCalledTimes(1);
    });

    it('raises a new alert once the 30 seconds are over', async () => {
        await press(patientToken);

        now += 31 * 1000;
        const again = await press(patientToken);

        expect(again.status).toBe(201);
        expect(again.body.code).toBe('SOS_SENT');
        expect(mockHarness.rows('sos_alerts')).toHaveLength(2);
        expect(broadcast).toHaveBeenCalledTimes(2);
    });
});

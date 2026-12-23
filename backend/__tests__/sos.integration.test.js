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
let channel;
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

    channel = jest.fn();
    mockHarness.supabaseAdmin.channel = channel;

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
    });

    it('raises a new alert once the 30 seconds are over', async () => {
        await press(patientToken);

        now += 31 * 1000;
        const again = await press(patientToken);

        expect(again.status).toBe(201);
        expect(again.body.code).toBe('SOS_SENT');
        expect(mockHarness.rows('sos_alerts')).toHaveLength(2);
    });
});

describe('who an alert reaches', () => {
    // The saved row is what Realtime delivers, under the table's access rules.
    // Nothing about the patient may go out on a channel anyone can join.
    it('sends nothing over a shared channel', async () => {
        const res = await press(patientToken);

        expect(res.body.code).toBe('SOS_SENT');
        expect(mockHarness.rows('sos_alerts')).toHaveLength(1);
        expect(channel).not.toHaveBeenCalled();
    });
});

describe('the caretaker side of an emergency', () => {
    let caretakerToken;
    beforeEach(() => { caretakerToken = mockHarness.authenticate(fixtures.caretaker); });

    const as = (method, path) => request(app)[method](path).set('Authorization', `Bearer ${caretakerToken}`);

    it('keeps an acknowledged alert on the open list until it is resolved', async () => {
        await press(patientToken);
        const [{ id }] = mockHarness.rows('sos_alerts');
        const open = async () => (await as('get', '/api/sos?resolved=false')).body.alerts.map(a => a.status);

        expect(await open()).toEqual(['active']);
        await as('patch', `/api/sos/${id}/acknowledge`);
        expect(await open()).toEqual(['acknowledged']);
        await as('patch', `/api/sos/${id}/resolve`);
        expect(await open()).toEqual([]);
    });

    it('is not held to the three-a-minute limit on raising alerts', async () => {
        const statuses = [];
        for (let i = 0; i < 6; i++) statuses.push((await as('get', '/api/sos')).status);
        expect(statuses).toEqual(Array(6).fill(200));
    });

    it('still limits how often an alert can be raised', async () => {
        const statuses = [];
        for (let i = 0; i < 4; i++) statuses.push((await press(patientToken)).status);
        expect(statuses).toEqual([201, 200, 200, 429]);
    });
});

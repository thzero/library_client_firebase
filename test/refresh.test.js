import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import LibraryMomentUtility from '@thzero/library_common/utility/moment.js';

import FirebaseAuthService from '../service/index.js';

const minute = 60 * 1000;

let auth;
let refreshes;
let lifetime;

const tokenResult = () => ({
	token: 'token',
	claims: {},
	expirationTime: new Date(Date.now() + lifetime).toUTCString()
});

beforeAll(() => {
	LibraryMomentUtility.initDateTime();
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
	refreshes = 0;
	lifetime = 60 * minute;
	auth = new FirebaseAuthService();
	auth._logger = { debug() {}, exception: vi.fn() };
	auth._serviceUser = { setTokenResult: async () => {}, setClaims: async () => {} };
	auth.announceToken = async () => {};
	auth.getExternalUser = async () => ({ uid: 'u' });
	auth.refreshTokenResult = async () => {
		if (++refreshes > 100)
			throw new Error('refresh loop');
		return tokenResult();
	};
});

afterEach(() => {
	vi.useRealTimers();
});

describe('token refresh', () => {
	it('refreshes once, 5 minutes before expiry', async () => {
		await auth.refreshToken('cid', { uid: 'u' }, false);
		expect(refreshes).toBe(1);

		await vi.advanceTimersByTimeAsync(55 * minute - 1);
		expect(refreshes).toBe(1);

		await vi.advanceTimersByTimeAsync(1);
		expect(refreshes).toBe(2);
	});

	it('waits at least 30 seconds when the clock says the token is nearly expired', async () => {
		// a client clock about 58 minutes fast: every new token expires in 2 minutes
		lifetime = 2 * minute;

		await auth.refreshToken('cid', { uid: 'u' }, false);
		// it refreshed again, at once, for as long as the clock was off
		expect(refreshes).toBe(1);

		await vi.advanceTimersByTimeAsync(5 * minute);
		expect(refreshes).toBe(11);
		expect(auth._logger.exception).not.toHaveBeenCalled();
	});

	it('waits 30 seconds when the expiry cannot be read', async () => {
		auth.refreshTokenResult = async () => {
			refreshes++;
			return { token: 'token', claims: {}, expirationTime: 'not a date' };
		};

		await auth.refreshToken('cid', { uid: 'u' }, false);
		await vi.advanceTimersByTimeAsync(30 * 1000 - 1);
		expect(refreshes).toBe(1);

		await vi.advanceTimersByTimeAsync(1);
		expect(refreshes).toBe(2);
	});

	it('keeps one timer however often the token is refreshed', async () => {
		await auth.refreshToken('cid', { uid: 'u' }, false);
		await auth.refreshToken('cid', { uid: 'u' }, false);
		await auth.refreshToken('cid', { uid: 'u' }, false);

		expect(vi.getTimerCount()).toBe(1);
	});

	it('logs a failed scheduled refresh', async () => {
		await auth.refreshToken('cid', { uid: 'u' }, false);
		auth.refreshTokenResult = async () => { throw new Error('offline'); };

		await vi.advanceTimersByTimeAsync(55 * minute);

		expect(auth._logger.exception).toHaveBeenCalledWith('FirebaseAuthService', 'refreshTokenExpiration', expect.any(Error), 'cid');
	});
});

describe('sign-out reported by Firebase', () => {
	it('clears the token, the claims and the refresh timer', async () => {
		const calls = [];
		auth._serviceUser = {
			setTokenResult: async (id, value) => calls.push([ 'tokenResult', value ]),
			setClaims: async (id, value) => calls.push([ 'claims', value ]),
			setUser: async (id, value) => calls.push([ 'user', value ]),
			setLoggedIn: async (id, value) => calls.push([ 'loggedIn', value ])
		};
		auth.announceToken = async (id, user, token) => calls.push([ 'announce', token ]);

		await auth.refreshToken('cid', { uid: 'u' }, false);
		expect(vi.getTimerCount()).toBe(1);
		calls.length = 0;

		// what another tab sees when the user signs out in this one
		await auth.updateExternalUser('cid', null);

		expect(calls).toEqual([
			[ 'tokenResult', null ],
			[ 'claims', null ],
			[ 'announce', null ],
			[ 'user', null ],
			[ 'loggedIn', false ]
		]);
		expect(vi.getTimerCount()).toBe(0);
	});
});

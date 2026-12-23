import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const firebase = vi.hoisted(() => ({
	apps: [],
	analyticsLoaded: false,
	appCheckLoaded: false,
	unsubscribe: null,
	getAnalytics: null,
	initializeAppCheck: null,
	ReCaptchaV3Provider: null,
	ReCaptchaEnterpriseProvider: null,
	initializeApp: null,
	getApp: null,
	getAuth: null,
	signInWithPopup: null
}));

vi.mock('firebase/app', () => ({
	getApp: (...args) => firebase.getApp(...args),
	getApps: () => firebase.apps,
	initializeApp: (...args) => firebase.initializeApp(...args)
}));

vi.mock('firebase/auth', () => ({
	getAuth: (...args) => firebase.getAuth(...args),
	signInWithPopup: (...args) => firebase.signInWithPopup(...args),
	GoogleAuthProvider: class {}
}));

vi.mock('firebase/analytics', () => {
	firebase.analyticsLoaded = true;
	return { getAnalytics: (...args) => firebase.getAnalytics(...args) };
});

vi.mock('firebase/app-check', () => {
	firebase.appCheckLoaded = true;
	return {
		initializeAppCheck: (...args) => firebase.initializeAppCheck(...args),
		ReCaptchaV3Provider: class { constructor(key) { this.type = 'v3'; this.key = key; } },
		ReCaptchaEnterpriseProvider: class { constructor(key) { this.type = 'enterprise'; this.key = key; } }
	};
});

const app = { name: '[DEFAULT]' };

const load = async () => (await import('../service/index.js')).default;

const service = async (configFirebase) => {
	const FirebaseAuthService = await load();
	const auth = new FirebaseAuthService();
	auth._logger = { debug() {}, exception: vi.fn(), warn: vi.fn() };
	auth._config = { getExternal: () => ({ firebase: configFirebase }) };
	auth.onAuthStateChanged = vi.fn(async () => {});
	return auth;
};

beforeEach(() => {
	vi.resetModules();
	firebase.apps = [];
	firebase.analyticsLoaded = false;
	firebase.appCheckLoaded = false;
	firebase.unsubscribe = vi.fn();
	firebase.getAnalytics = vi.fn();
	firebase.initializeAppCheck = vi.fn();
	firebase.initializeApp = vi.fn(() => app);
	firebase.getApp = vi.fn(() => app);
	firebase.getAuth = vi.fn(() => ({
		onAuthStateChanged: vi.fn((callback) => {
			callback(null);
			return firebase.unsubscribe;
		})
	}));
	firebase.signInWithPopup = vi.fn();
});

afterEach(() => {
	delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN;
	delete globalThis.window;
});

describe('analytics', () => {
	it('is not loaded without a measurementId', async () => {
		const auth = await service({ apiKey: 'key' });

		expect(await auth.initialize('cid')).toBe(true);
		expect(firebase.analyticsLoaded).toBe(false);
	});

	it('is loaded and started for the app with a measurementId', async () => {
		const auth = await service({ apiKey: 'key', measurementId: 'G-1' });

		await auth.initialize('cid');

		await vi.waitFor(() => expect(firebase.getAnalytics).toHaveBeenCalledWith(app));
	});
});

describe('firebase app', () => {
	it('reuses an app that is already initialized', async () => {
		firebase.apps = [ app ];
		const auth = await service({ apiKey: 'key' });

		await auth.initialize('cid');

		expect(firebase.initializeApp).not.toHaveBeenCalled();
		expect(firebase.getAuth).toHaveBeenCalledWith(app);
	});

	it('initializes the app without the App Check settings', async () => {
		const auth = await service({ apiKey: 'key', appCheck: { siteKey: 'site' } });

		await auth.initialize('cid');

		expect(firebase.initializeApp).toHaveBeenCalledWith({ apiKey: 'key' });
	});

	it('keeps the auth listener so dispose can remove it', async () => {
		const auth = await service({ apiKey: 'key' });
		await auth.initialize('cid');

		auth.dispose();

		expect(firebase.unsubscribe).toHaveBeenCalledTimes(1);
	});

	it('removes the previous auth listener when initialized again', async () => {
		const auth = await service({ apiKey: 'key' });
		await auth.initialize('cid');
		await auth.initialize('cid');

		expect(firebase.unsubscribe).toHaveBeenCalledTimes(1);
	});
});

describe('app check', () => {
	it('is off unless configured', async () => {
		const auth = await service({ apiKey: 'key' });

		await auth.initialize('cid');

		expect(firebase.appCheckLoaded).toBe(false);
	});

	it('uses reCAPTCHA v3 by default', async () => {
		const auth = await service({ apiKey: 'key', appCheck: { siteKey: 'site' } });

		await auth.initialize('cid');

		expect(firebase.initializeAppCheck).toHaveBeenCalledWith(app, {
			provider: expect.objectContaining({ type: 'v3', key: 'site' }),
			isTokenAutoRefreshEnabled: true
		});
	});

	it('uses reCAPTCHA Enterprise when configured', async () => {
		const auth = await service({ apiKey: 'key', appCheck: { provider: 'recaptchaEnterprise', siteKey: 'site', isTokenAutoRefreshEnabled: false } });

		await auth.initialize('cid');

		expect(firebase.initializeAppCheck).toHaveBeenCalledWith(app, {
			provider: expect.objectContaining({ type: 'enterprise', key: 'site' }),
			isTokenAutoRefreshEnabled: false
		});
	});

	it('is started before the auth listener', async () => {
		const order = [];
		firebase.initializeAppCheck = vi.fn(() => order.push('appCheck'));
		const getAuth = firebase.getAuth;
		firebase.getAuth = vi.fn((...args) => {
			order.push('auth');
			return getAuth(...args);
		});
		const auth = await service({ apiKey: 'key', appCheck: { siteKey: 'site' } });

		await auth.initialize('cid');

		expect(order).toEqual([ 'appCheck', 'auth' ]);
	});

	describe('debug token', () => {
		beforeEach(() => {
			delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN;
		});

		afterEach(() => {
			vi.unstubAllEnvs();
			delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN;
		});

		it('sets the debug token in development', async () => {
			vi.stubEnv('NODE_ENV', 'development');
			const auth = await service({ apiKey: 'key', appCheck: { siteKey: 'site', debugToken: 'debug' } });

			await auth.initialize('cid');

			expect(globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN).toBe('debug');
			expect(auth._logger.warn).not.toHaveBeenCalled();
		});

		it.each([ 'production', '' ])('ignores the debug token and warns when NODE_ENV is %j', async (env) => {
			vi.stubEnv('NODE_ENV', env);
			const auth = await service({ apiKey: 'key', appCheck: { siteKey: 'site', debugToken: true } });

			await auth.initialize('cid');

			expect(globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN).toBeUndefined();
			expect(auth._logger.warn).toHaveBeenCalledWith('FirebaseAuthService', '_initializeAppCheck', expect.stringContaining('debugToken'), null, 'cid');
			expect(firebase.initializeAppCheck).toHaveBeenCalled();
		});
	});

	it('refuses an unknown provider', async () => {
		const auth = await service({ apiKey: 'key', appCheck: { provider: 'other', siteKey: 'site' } });

		await expect(auth.initialize('cid')).rejects.toThrow('Invalid firebase appCheck provider.');
		expect(firebase.initializeAppCheck).not.toHaveBeenCalled();
	});
});

describe('signIn', () => {
	it('updates the user before leaving the page', async () => {
		const auth = await service({ apiKey: 'key' });
		auth.isAuthenticated = async () => false;
		firebase.signInWithPopup = vi.fn(async () => ({ user: { uid: 'u' } }));
		let updated = false;
		auth.updateExternalUser = vi.fn(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
			updated = true;
		});
		let updatedWhenLeaving = null;
		globalThis.window = { location: { set href(value) { updatedWhenLeaving = updated; } } };

		expect(await auth.signIn('cid')).toBe(true);
		expect(updatedWhenLeaving).toBe(true);
	});
});

import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider } from "firebase/auth";

import LibraryClientConstants from '@thzero/library_client/constants.js';

import LibraryClientUtility from '@thzero/library_client/utility/index.js';
import LibraryCommonUtility from '@thzero/library_common/utility/index.js';
import LibraryMomentUtility from '@thzero/library_common/utility/moment.js';

import UserAuthService from '@thzero/library_client/service/auth/user.js';

class FirebaseAuthService extends UserAuthService {
	constructor() {
		super();

		this._app = null;
		this._auth = null;
		this._unsubscribeAuth = null;

		// this._lock = false
		this._polling = null;
		this._refreshBefore = 5 * 60 * 1000;
		this._refreshMinimum = 30 * 1000;

		this._serviceRouter = null;
		this._serviceSecurity = null;
		this._serviceStore = null;
	}

	async init(injector) {
		await super.init(injector);

		this._serviceRouter = this._injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_ROUTER);
		// resolveAuthorization reads both; neither was ever assigned
		this._serviceSecurity = this._injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_SECURITY);
		this._serviceStore = this._injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_STORE);
	}

	async deleteUser(correlationId) {
		try {
			const user = await this.getExternalUser();
			if (!user)
				return;

			await user.delete();
			await this._serviceUser.resetUser(correlationId);
		}
		catch (err) {
			this._logger.exception('FirebaseAuthService', 'deleteUser', err, correlationId);
			throw err;
		}
	}

	dispose() {
		if (this._unsubscribeAuth) {
			this._unsubscribeAuth();
			this._unsubscribeAuth = null;
		}
		if (this._polling) {
			clearTimeout(this._polling);
			this._polling = null;
		}
	}

	async getExternalUser() {
		if (this._auth) {
			this._logger.debug('FirebaseAuthService', 'getExternalUser', 'user.uid', this._auth.currentUser?.uid);
			return this._auth.currentUser;
		}
		return null;
	}

	async initialize(correlationId, router) {
		const configExternal = this._config.getExternal();
		if (!configExternal)
			throw new Error('Invalid external config.');
		const configFirebase = configExternal.firebase;
		if (!configFirebase)
			throw new Error('Invalid firebase config.');
		// initializeApp(configFirebase);
		// if (configFirebase.measurementId)
		// 	getAnalytics();
		this._initializeFirebase(correlationId, configExternal, configFirebase);

		await this._initializeAppCheck(correlationId, configExternal, configFirebase);

		let outsideResolve;
		let outsideReject;
		const promiseAuth = new Promise(function(resolve, reject) {
			outsideResolve = resolve;
			outsideReject = reject;
		});

		this._initializeAuth(correlationId, configExternal, configFirebase, outsideResolve, outsideReject);

		this._initializeAnalytics(correlationId, configExternal, configFirebase);

		return promiseAuth;
	}

	async isAuthenticated() {
		const user = await this.getExternalUser();
		this._logger.debug('FirebaseAuthService', 'isAuthenticated', 'user.uid', user?.uid);
		return LibraryCommonUtility.isNotNull(user);
	}

	async onAuthStateChanged(user) {
		const correlationId = LibraryCommonUtility.correlationId();
		try {
			await this.updateExternalUser(correlationId, user, true);
			// if (!user)
			// 	return

			await this._serviceUser.setAuthCompleted(correlationId, true);
			this._serviceEvent.emit(LibraryClientConstants.EventKeys.Auth.Refresh, user);
		}
		catch (err) {
			this._logger.exception('FirebaseAuthService', 'onAuthStateChanged', err, correlationId);
		}

		// try {
		// 	if (!user) {
		// 		if (this._polling)
		// 			clearInterval(this._polling)
		// 		return
		// 	}

		// 	const self = this
		// 	this._polling = setInterval(async () => {
		// 		await self.refreshToken(self.user, true).then()
		// 	}, 60 * 1000)
		// }
		// catch (err) {
		// 	this._logger.exception('FirebaseAuthService', 'onAuthStateChanged', err, correlationId)
		// }
	}

	async refreshToken(correlationId, user, forceRefresh) {
		forceRefresh = forceRefresh !== null ? forceRefresh : false;
		this._logger.debug('FirebaseAuthService', 'refreshToken', 'forceRefresh', forceRefresh, correlationId);

		try {
			this._logger.debug('FirebaseAuthService', 'refreshToken', 'user.id', user?.id ?? user?.uid, correlationId);
			if (!user) {
				if (this._polling) {
					clearTimeout(this._polling);
					this._polling = null;
				}
				await this._serviceUser.setTokenResult(correlationId, null);
				await this._serviceUser.setClaims(correlationId, null);
				await this.announceToken(correlationId, user, null);

				return;
			}

			this._logger.debug('FirebaseAuthService', 'refreshToken', 'forceRefresh', forceRefresh, correlationId);
			const currentUser = await this.getExternalUser();
			this._logger.debug('FirebaseAuthService', 'refreshToken', 'currentUser.uid', currentUser?.uid, correlationId);
			if (!currentUser)
				return;

			if (this._polling)
				clearTimeout(this._polling);

			let token = null;

			const tokenResult = await this.refreshTokenResult(correlationId, forceRefresh);
			if (tokenResult) {
				await this._serviceUser.setTokenResult(correlationId, tokenResult);
				token = tokenResult.token;
				let claims = LibraryCommonUtility.isNotNull(token) ? tokenResult.claims : null;
				claims = claims?.custom ?? null;
				await this._serviceUser.setClaims(correlationId, claims);

				this.refreshTokenExpiration(correlationId, tokenResult, user);
			}
			else {
				await this._serviceUser.setTokenResult(correlationId, null);
				await this._serviceUser.setClaims(correlationId, null);
			}

			await this.announceToken(correlationId, user, token);
		}
		catch (err) {
			this._logger.exception('FirebaseAuthService', 'refreshToken', err, correlationId);
			throw err;
		}
	}

	// One timer, 5 minutes before expiry, and never sooner than 30 seconds: with a
	// client clock running fast, every new token looks nearly expired, and an
	// immediate refresh looped against Google's token endpoint.
	async refreshTokenExpiration(correlationId, tokenResult, user) {
		const expired = LibraryMomentUtility.getDateParse(tokenResult.expirationTime);
		const now = LibraryMomentUtility.getDate();
		const diff = expired.diff(now);
		const delay = Number.isFinite(diff) ? Math.max(diff - this._refreshBefore, this._refreshMinimum) : this._refreshMinimum;

		if (this._polling)
			clearTimeout(this._polling);

		this._polling = setTimeout(() => {
			this._polling = null;
			this.refreshToken(correlationId, user, true).catch((err) => {
				this._logger.exception('FirebaseAuthService', 'refreshTokenExpiration', err, correlationId);
			});
		}, delay);
	}

	async refreshTokenResult(correlationId, forceRefresh) {
		const currentUser = await this.getExternalUser();
		if (!currentUser)
			return null;
		return await currentUser.getIdTokenResult(forceRefresh);
	}

	async resolveAuthorization(correlationId, requiresAuthRoles, requiresAuthLogical) {
		// const serviceAuth = LibraryClientUtility.$injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_AUTH);
		// const serviceLogger = LibraryClientUtility.$injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_LOGGER);
		// const serviceSecurity = LibraryClientUtility.$injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_SECURITY);
		// const serviceStore = LibraryClientUtility.$injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_STORE);
		this._logger.info2('requiresAuth');
		let isLoggedIn = await this.isAuthenticated();
		this._logger.info2('authorization.isLoggedIn', isLoggedIn);
		// console.log('authorization.isLoggedIn', isLoggedIn);
		if (!isLoggedIn) {
			// Briefly wait for authentication to settle...
			let i = 0;
			// was while (await this.sleep(150)): sleep resolves to undefined, so it never waited
			for (;;) {
				await this.sleep(150);
				if (this._serviceStore.userAuthCompleted) {
					this._logger.info2('authorization.userAuthCompleted', this._serviceStore.userAuthCompleted);
					// console.log('authorization.userAuthCompleted', userAuthCompleted);
					break;
				}
				i++;
				this._logger.info2('waiting... ' + i);
				if (i > 5) {
					this._logger.warn2('authorization.userAuthCompleted failed');
					break;
				}
			}
			const isLoggedInAuthCompleted = await this.isAuthenticated();
			this._logger.info2('authorization.isLoggedIn.userAuthCompleted', isLoggedInAuthCompleted);
			// console.log('authorization.isLoggedIn.userAuthCompleted', isLoggedInAuthCompleted);
			isLoggedIn = isLoggedInAuthCompleted;
		}
		this._logger.info2('authorization.isLoggedIn.final', isLoggedIn);
		// console.log('authorization.isLoggedIn.final', isLoggedIn);
		if (!isLoggedIn) {
			this._logger.warn2('authorization.isLoggedIn - failed');
			// console.log('authorization.isLoggedIn - failed');
			// LibraryClientUtility.$EventBus.on('auth-refresh', (user) => {
			//	 this._logger.debug('auth-refresh', user)
			//	 this._logger.debug('middleware', 'auth-refresh', null, user, correlationId);
			//	 next()
			// })
			// return
			return false;
		}

		this._logger.info2('authorization.isLoggedIn - success');
		// console.log('authorization.isLoggedIn - success');

		// Firebase restores its user at once, but the app's user, which carries
		// the roles, comes from the backend afterward; checked before it arrived,
		// a page opened directly found no user and was sent home.
		const user = await this._awaitUser();
		let success = true;
		// console.log('authorization.requiresAuthRoles', requiresAuthRoles);
		this._logger.debug('FirebaseAuthService', 'resolveAuthorization', 'requiresAuthRoles', requiresAuthRoles);
		// console.log('authorization.requiresAuthLogical', requiresAuthLogical);
		this._logger.debug('FirebaseAuthService', 'resolveAuthorization', 'requiresAuthLogical', requiresAuthLogical);

		if (Array.isArray(requiresAuthRoles) ? (requiresAuthRoles.length > 0) : !!requiresAuthRoles) {
			success = await this._serviceSecurity.authorizationCheckRoles(correlationId, user, requiresAuthRoles, requiresAuthLogical);
			this._logger.info2('authorization.roles.success', success);
			// console.log('authorization.roles.success', success);
		}

		this._logger.debug('FirebaseAuthService', 'resolveAuthorization', 'success', success, correlationId);
		// console.log('authorization.roles.success', success);
		this._logger.info2('authorization.roles.success', success);
		if (!success) {
			this._logger.warn2('authorization.roles - failed');
			// console.log('authorization.roles - failed');
			LibraryClientUtility.$navRouter.push('/', null, () => {
				// LibraryClientUtility.$navRouter.push('/')
				// window.location.href = '/'
			});
			return false;
		}

		this._logger.debug('FirebaseAuthService', 'resolveAuthorization', 'roles.success', true, correlationId);
		// console.log('authorization.roles - success');

		return true;
	}

	async signIn(correlationId) {
		if (await this.isAuthenticated())
			return false;

		try {
			const provider = new GoogleAuthProvider();
			const result = await signInWithPopup(this._auth, provider);
			if (result && result.user) {
				//const credential = GoogleAuthProvider.credentialFromResult(result);
				// const token = credential.accessToken;
				await this.updateExternalUser(correlationId, result.user);
				// this._serviceRouter.route('/')
				window.location.href = '/';
				return true;
			}

			await this.updateExternalUser(correlationId, null);
		}
		catch (err) {
			this._logger.exception('FirebaseAuthService', 'signIn', err, correlationId);
			await this.updateExternalUser(correlationId, null);
		}

		return true;
	}

	async signInCompleted(correlationId) {
		// if (await auth.isAuthenticated())
		//   return
		// this._auth.getRedirectResult().then(function (result) {
		// 	if (result.credential) {
		// 		// This gives you a Google Access Token. You can use it to access the Google API.
		// 		// eslint-disable-next-line
		// 		var token = result.credential.accessToken
		// 		// ...
		// 	}
		// 	// The signed-in user info.
		// 	// eslint-disable-next-line
		// 	var user = result.user
		// }).catch(function (error) {
		// 	// Handle Errors here.
		// 	// eslint-disable-next-line
		// 	var errorCode = error.code
		// 	// eslint-disable-next-line
		// 	var errorMessage = error.message
		// 	// The email of the user's account used.
		// 	// eslint-disable-next-line
		// 	var email = error.email
		// 	// The firebase.auth.AuthCredential type that was used.
		// 	// eslint-disable-next-line
		// 	var credential = error.credential
		// 	// ...
		// })
	}

	async signOut(correlationId) {
		try {
			// await this._auth.signOut()
			// await this._serviceUser.dispatcher.user.setTokenResult(correlationId, null)
			// await this._serviceUser.dispatcher.user.setClaims(correlationId, null)
			// await this._serviceUser.dispatcher.user.setUser(correlationId, null)
			// await this._serviceUser.dispatcher.user.setLoggedIn(correlationId, false)

			const list = [];
			list.push(this._auth.signOut());
			// list.push(this._serviceUser.dispatcher.user.setTokenResult(correlationId, null))
			// list.push(this._serviceUser.dispatcher.user.setClaims(correlationId, null))
			// list.push(this._serviceUser.dispatcher.user.setUser(correlationId, null))
			// list.push(this._serviceUser.dispatcher.user.setLoggedIn(correlationId, false))
			list.push(this._serviceUser.resetUser(correlationId));
			list.push(this._serviceUser.setAuthCompleted(correlationId, false));

			await Promise.all(list);

			// this._serviceRouter.route('/')
			window.location.href = '/';
		}
		catch (err) {
			this._logger.exception('FirebaseAuthService', 'signOut', err, correlationId);
		}
	}

	sleep(ms) {
	  return new Promise((resolve) => {
		setTimeout(resolve, ms);
	  });
	}

	get token() {
		return this._serviceUser.token;
	}

	get user() {
		return this._serviceUser.user;
	}

	// async token(forceRefresh) {
	// 	if (!forceRefresh)
	// 		forceRefresh = false

	// 	const user = this.user
	// 	this._logger.debug('FirebaseAuthService', 'token', 'user', user, correlationId);
	// 	if (!user)
	// 		return null

	// 	this._logger.debug('FirebaseAuthService', 'token', 'forceRefresh', forceRefresh, correlationId)
	// 	return this.refreshToken'FirebaseAuthService', 'token', user, forceRefresh)
	// }

	async updateExternalUser(correlationId, user) {
		// if (this._lock)
		// 	return

		try {
			// if (this._lock)
			// 	return

			// this._lock = true

			user = this._convert(correlationId, user);
			if (!user) {
				// signed out, here or in another tab: the token and claims go too, or
				// requests keep carrying a valid token until it expires
				await this.refreshToken(correlationId, null);
				await this._serviceUser.setUser(correlationId, null);
				await this._serviceUser.setLoggedIn(correlationId, false);
				return;
			}

			await this.refreshToken(correlationId, user);
			const response = await this._serviceUser.updateExternal(correlationId, user);
			if (this._hasSucceeded(response)) {
				await this._serviceUser.setUser(correlationId, response.results);
				await this._serviceUser.setLoggedIn(correlationId, true);
			}
		}
		finally {
			// this._lock = false
		}
	}

	// The app's user, once the backend has answered for the signed-in user;
	// null if it has not within the wait.
	async _awaitUser(wait = 10000, interval = 100) {
		for (let waited = 0; ; waited += interval) {
			const user = this._serviceUser.user;
			if (user || this._serviceStore.userAuthCompleted || (waited >= wait))
				return user ?? null;
			await this.sleep(interval);
		}
	}

	_convert(correlationId, requestedUser) {
		if (requestedUser) {
			const user = {};
			user.id = requestedUser.uid;
			user.name = requestedUser.displayName;
			user.picture = requestedUser.photoURL;
			user.email = requestedUser.email;
			return user;
		}

		return null;
	}

	async _initializeAnalytics(correlationId, configExternal, configFirebase) {
		if (!configFirebase.measurementId)
			return;

		try {
			const { getAnalytics } = await import('firebase/analytics');
			getAnalytics(this._app);
		}
		catch (err) {
			this._logger.exception('FirebaseAuthService', '_initializeAnalytics', err, correlationId);
		}
	}

	async _initializeAppCheck(correlationId, configExternal, configFirebase) {
		const configAppCheck = configFirebase.appCheck;
		if (!configAppCheck?.siteKey)
			return;

		const providerName = configAppCheck.provider ?? 'recaptchaV3';
		if ((providerName !== 'recaptchaV3') && (providerName !== 'recaptchaEnterprise'))
			throw new Error('Invalid firebase appCheck provider.');

		if (LibraryCommonUtility.isNotNull(configAppCheck.debugToken)) {
			if (LibraryCommonUtility.isDev)
				globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = configAppCheck.debugToken;
			else
				this._logger.warn('FirebaseAuthService', '_initializeAppCheck', 'appCheck.debugToken is ignored outside development; remove it from this configuration.', null, correlationId);
		}

		const { initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } = await import('firebase/app-check');
		const provider = (providerName === 'recaptchaEnterprise') ? new ReCaptchaEnterpriseProvider(configAppCheck.siteKey) : new ReCaptchaV3Provider(configAppCheck.siteKey);
		initializeAppCheck(this._app, {
			provider,
			isTokenAutoRefreshEnabled: configAppCheck.isTokenAutoRefreshEnabled ?? true
		});
	}

	_initializeAuth(correlationId, configExternal, configFirebase, outsideResolve, outsideReject) {
		this._auth = getAuth(this._app);

		if (this._unsubscribeAuth)
			this._unsubscribeAuth();

		const self = this;
		const firebaseAuth = this._auth;
		let init = false;
		this._unsubscribeAuth = firebaseAuth.onAuthStateChanged(async function(user) {
			// const auth = LibraryClientUtility.$injector.getService(LibraryClientConstants.InjectorKeys.SERVICE_AUTH);
			// await auth.onAuthStateChanged(user);
			await self.onAuthStateChanged(user);
			if (!init) {
				init = true;
				outsideResolve(true);
				return;
			}

			outsideReject();
		});
	}

	_initializeFirebase(correlationId, configExternal, configFirebase) {
		if (getApps().length) {
			this._app = getApp();
			return;
		}

		const { appCheck, ...options } = configFirebase;
		this._app = initializeApp(options);
	}
}

export default FirebaseAuthService;

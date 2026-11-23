// The Firebase web app's settings. Only sign-in uses them; nothing else in the canvas talks to Firebase.
// Project "avec-cli", web app "Avec". These are public: every page that signs in with Firebase carries them.
// What keeps a canvas private is our own list of who may open it, checked by the Worker.
export const firebaseConfig = {
  apiKey: 'AIzaSyD3GRCNOQnrCa0AHqOiMLa-EIG3OhrJNiM',
  // On avec.dev, Firebase's sign-in pages are served under our own address (the Worker passes /__/auth/ through),
  // so Google says "Sign in to avec.dev". Anywhere else, such as localhost, Firebase's own address is used.
  // "https://avec.dev/__/auth/handler" is on the Google OAuth client's list of redirect URIs. A change to that
  // list takes Google minutes to hours to pick up everywhere; switching before it has breaks sign-in.
  authDomain: typeof location !== 'undefined' && location.hostname === 'avec.dev' ? 'avec.dev' : 'avec-cli.firebaseapp.com',
  projectId: 'avec-cli',
  appId: '1:591880486441:web:7510eb6b5682a23b7a6638',
};

/** False until the placeholders above are replaced: the page then says sign-in is not set up, instead of failing. */
export const firebaseReady = !Object.values(firebaseConfig).some((v) => v.startsWith('FILL_ME'));

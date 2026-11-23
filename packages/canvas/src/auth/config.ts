// The Firebase web app's settings. Only sign-in uses them; nothing else in the canvas talks to Firebase.
// Project "avec-cli", web app "Avec". These are public: every page that signs in with Firebase carries them.
// What keeps a canvas private is our own list of who may open it, checked by the Worker.
export const firebaseConfig = {
  apiKey: 'AIzaSyD3GRCNOQnrCa0AHqOiMLa-EIG3OhrJNiM',
  // Firebase's own address. Google names this address on its sign-in screen. To have it say "avec.dev" instead,
  // "https://avec.dev/__/auth/handler" must first be added to the Google OAuth client's authorized redirect
  // URIs (Google Cloud console, Credentials); then this can become 'avec.dev' on that site. The Worker already
  // passes /__/auth/ through. Switching before the address is on Google's list breaks sign-in.
  authDomain: 'avec-cli.firebaseapp.com',
  projectId: 'avec-cli',
  appId: '1:591880486441:web:7510eb6b5682a23b7a6638',
};

/** False until the placeholders above are replaced: the page then says sign-in is not set up, instead of failing. */
export const firebaseReady = !Object.values(firebaseConfig).some((v) => v.startsWith('FILL_ME'));

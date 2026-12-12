import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInAnonymously
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyBjx3CEPnxitdmDmtcivuC8g8ZNZ7VPbp4",
  authDomain: "dnd-maze-game.firebaseapp.com",
  databaseURL: "https://dnd-maze-game-default-rtdb.firebaseio.com",
  projectId: "dnd-maze-game",
  storageBucket: "dnd-maze-game.firebasestorage.app",
  messagingSenderId: "704884970401",
  appId: "1:704884970401:web:545f1247cbff20c49871e0"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const database = getDatabase(app);

let authenticationPromise;

export function getSignedInUser() {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  if (authenticationPromise) return authenticationPromise;

  authenticationPromise = new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = onAuthStateChanged(auth, async (user) => {
      unsubscribe();
      if (user) {
        resolve(user);
        return;
      }

      try {
        const credential = await signInAnonymously(auth);
        resolve(credential.user);
      } catch (error) {
        reject(error);
      }
    }, reject);
  }).finally(() => {
    authenticationPromise = undefined;
  });

  return authenticationPromise;
}

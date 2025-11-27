import React, { useState, useEffect, useCallback } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, collection, query, onSnapshot, addDoc, deleteDoc, doc, setLogLevel } from 'firebase/firestore';
import { Sparkles, Trash2, Loader2, Feather } from 'lucide-react';

// --- Global Variables (Provided by the Canvas Environment) ---
// These variables are globally available in the Canvas sandbox.
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-note-app';
const firebaseConfig = JSON.parse(typeof __firebase_config !== 'undefined' ? __firebase_config : '{}');
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;
const apiKey = ""; // API key is handled by the environment

// --- Gemini API Configuration for AI Title Generation ---
const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-09-2025:generateContent?key=${apiKey}`;

// Function to generate a title using the Gemini API
const generateTitle = async (content) => {
  const systemPrompt = "You are a helpful assistant. Analyze the user's note content and generate a concise, descriptive title (5 words maximum) for it. Respond with only the title text.";
  const userQuery = content;

  const payload = {
    contents: [{ parts: [{ text: userQuery }] }],
    systemInstruction: { parts: [{ text: systemPrompt }] },
  };

  try {
    let response = null;
    let attempts = 0;
    const maxAttempts = 5;
    let delay = 1000;

    while (attempts < maxAttempts) {
      attempts++;
      response = await fetch(GEMINI_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (response.ok) {
        break;
      }

      if (attempts < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, delay));
        delay *= 2; // Exponential backoff
      } else {
        throw new Error('Maximum API retry attempts reached.');
      }
    }

    const result = await response.json();
    const text = result?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || 'New Note';
    // Clean up any stray quotation marks or markdown headers
    return text.replace(/["#]/g, '').trim();

  } catch (error) {
    console.error("Gemini API call failed:", error);
    return "Untitled Note (AI Failed)";
  }
};


// --- Main Application Component ---
const App = () => {
  // Firebase State
  const [db, setDb] = useState(null);
  const [auth, setAuth] = useState(null);
  const [userId, setUserId] = useState(null);
  const [isAuthReady, setIsAuthReady] = useState(false);

  // App State
  const [notes, setNotes] = useState([]);
  const [newNoteContent, setNewNoteContent] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  // 1. Firebase Initialization and Authentication
  useEffect(() => {
    // Enable debug logging for Firestore
    setLogLevel('error'); // Use 'debug' if troubleshooting is needed

    if (Object.keys(firebaseConfig).length === 0) {
      console.error("Firebase config is missing. Cannot initialize app.");
      return;
    }

    try {
      const app = initializeApp(firebaseConfig);
      const firestore = getFirestore(app);
      const firebaseAuth = getAuth(app);

      setDb(firestore);
      setAuth(firebaseAuth);

      // Sign in using custom token or anonymously
      const signIn = async () => {
        try {
          if (initialAuthToken) {
            await signInWithCustomToken(firebaseAuth, initialAuthToken);
          } else {
            await signInAnonymously(firebaseAuth);
          }
        } catch (error) {
          console.error("Firebase Sign-In Failed:", error);
          // Fallback to anonymous if custom token fails
          await signInAnonymously(firebaseAuth);
        }
      };

      signIn();

      // Listen for auth state changes to get the final userId
      const unsubscribe = onAuthStateChanged(firebaseAuth, (user) => {
        if (user) {
          setUserId(user.uid);
        }
        setIsAuthReady(true);
      });

      return () => unsubscribe();

    } catch (e) {
      console.error("Failed to initialize Firebase:", e);
      setIsAuthReady(true);
      setIsLoading(false);
    }
  }, []);

  // 2. Real-time Notes Listener (onSnapshot)
  useEffect(() => {
    if (!db || !isAuthReady || !userId) {
      // Guard clause: Do not fetch data until auth is ready and we have a userId
      return;
    }

    setIsLoading(true);

    // Path for private notes: /artifacts/{appId}/users/{userId}/notes
    const notesCollectionPath = `artifacts/${appId}/users/${userId}/notes`;
    const notesRef = collection(db, notesCollectionPath);

    // Use onSnapshot to listen for real-time changes
    const q = query(notesRef);
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const fetchedNotes = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        // Ensure date is a readable format for sorting
        createdAt: doc.data().createdAt?.toDate ? doc.data().createdAt.toDate() : new Date(),
      }));

      // Sort notes by creation date, newest first
      fetchedNotes.sort((a, b) => b.createdAt - a.createdAt);

      setNotes(fetchedNotes);
      setIsLoading(false);
    }, (error) => {
      console.error("Error fetching notes:", error);
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, [db, isAuthReady, userId]);

  // 3. CRUD Operations

  // Function to add a new note
  const addNote = useCallback(async () => {
    if (!newNoteContent.trim() || !db || !userId) return;

    setIsSaving(true);
    try {
      // Generate a title using the AI
      const title = await generateTitle(newNoteContent);

      const notesCollectionPath = `artifacts/${appId}/users/${userId}/notes`;
      await addDoc(collection(db, notesCollectionPath), {
        title: title,
        content: newNoteContent,
        createdAt: new Date(),
      });
      setNewNoteContent('');
    } catch (error) {
      console.error('Error adding note:', error);
      // In a real app, you'd show a user-facing error message here
    } finally {
      setIsSaving(false);
    }
  }, [db, userId, newNoteContent]);

  // Function to delete a note
  const deleteNote = useCallback(async (noteId) => {
    if (!db || !userId) return;

    try {
      const docPath = `artifacts/${appId}/users/${userId}/notes/${noteId}`;
      await deleteDoc(doc(db, docPath));
    } catch (error) {
      console.error('Error deleting note:', error);
    }
  }, [db, userId]);

  // Handle Enter key for quick submission
  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      addNote();
    }
  };

  // --- UI Rendering ---

  // Loading/Error state indicator
  if (isLoading && !notes.length) {
    return (
      <div className="flex justify-center items-center h-screen bg-gray-50">
        <Loader2 className="w-8 h-8 text-indigo-500 animate-spin mr-2" />
        <p className="text-gray-600">Loading notes and setting up secure connection...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center p-4 sm:p-8 font-sans">
      <header className="w-full max-w-4xl mb-8">
        <div className="flex justify-between items-center pb-2 border-b border-gray-200">
          <h1 className="text-3xl font-extrabold text-indigo-600 flex items-center">
            <Feather className="w-8 h-8 mr-2" /> Simple Sticky Notes
          </h1>
          <p className="text-sm text-gray-500 hidden sm:block">
            User ID: <span className="font-mono text-xs bg-gray-200 p-1 rounded-sm">{userId || 'Loading...'}</span>
          </p>
        </div>
      </header>

      {/* Note Creation Area */}
      <div className="w-full max-w-4xl bg-white shadow-xl rounded-xl p-5 mb-8">
        <h2 className="text-xl font-semibold text-gray-700 mb-3">What's on your mind?</h2>
        <textarea
          value={newNoteContent}
          onChange={(e) => setNewNoteContent(e.target.value)}
          onKeyDown={handleKeyPress}
          rows="4"
          placeholder="Start typing your note here. Press Enter or click 'Add Note' to save. (Your notes are private and saved in Firestore)"
          className="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 resize-none transition duration-150"
        />
        <button
          onClick={addNote}
          disabled={!newNoteContent.trim() || isSaving}
          className={`mt-3 w-full sm:w-auto px-6 py-2 rounded-lg text-white font-bold transition duration-300 transform ${
            !newNoteContent.trim() || isSaving
              ? 'bg-indigo-300 cursor-not-allowed'
              : 'bg-indigo-600 hover:bg-indigo-700 hover:shadow-lg active:scale-95'
          } flex items-center justify-center`}
        >
          {isSaving ? (
            <>
              <Loader2 className="w-5 h-5 mr-2 animate-spin" /> Saving...
            </>
          ) : (
            <>
              <Sparkles className="w-5 h-5 mr-2" /> Add Note (AI Title)
            </>
          )}
        </button>
      </div>

      {/* Notes List */}
      <main className="w-full max-w-4xl">
        <h2 className="text-2xl font-bold text-gray-800 mb-4 border-b pb-2">Your Notes ({notes.length})</h2>
        {notes.length === 0 && !isLoading ? (
          <div className="text-center p-10 bg-white rounded-xl shadow-md">
            <p className="text-gray-500 text-lg">You have no notes yet. Start by typing one above!</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {notes.map((note) => (
              <div key={note.id} className="bg-yellow-50 border-t-4 border-yellow-400 shadow-md rounded-lg p-4 flex flex-col justify-between transition hover:shadow-xl relative">
                <div>
                  <h3 className="text-lg font-bold text-gray-800 mb-2">{note.title}</h3>
                  <p className="text-gray-600 whitespace-pre-wrap text-sm mb-4">{note.content}</p>
                </div>
                <div className="flex justify-between items-center text-xs text-gray-400 pt-2 border-t border-yellow-100">
                  <span>{new Date(note.createdAt).toLocaleString()}</span>
                  <button
                    onClick={() => deleteNote(note.id)}
                    className="p-1 rounded-full text-red-400 hover:text-red-600 hover:bg-red-100 transition duration-150"
                    title="Delete Note"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {isLoading && notes.length > 0 && (
           <div className="flex justify-center py-4 text-indigo-500">
             <Loader2 className="w-5 h-5 mr-2 animate-spin" /> Fetching updates...
           </div>
        )}
      </main>
    </div>
  );
};

export default App;

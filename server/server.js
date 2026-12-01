import express from 'express';
import { fileURLToPath } from 'node:url';

const app = express();
const PORT = process.env.PORT || 3000;
const CLIENT_DIR = fileURLToPath(new URL('../client/dist/client/browser', import.meta.url));
// Starting with 10, maybe user defined later
const TOTAL_ROUNDS = 10;
const MAX_PLAYLIST_TRACKS = 500;
const MAX_REDIRECTS = 5;
const games = new Map();

// First pass at scoring, will tune later if needed
const SCORE_TIERS = [
  { maxSeconds: 2, points: 1000 },
  { maxSeconds: 5, points: 800 },
  { maxSeconds: 10, points: 600 },
  { maxSeconds: 15, points: 400 },
  { maxSeconds: 30, points: 200 },
];

app.use(express.json());

// Genres; ids match Deezer's category ids
const GENRES = [
  { id: 0, name: 'Global Top' },
  { id: 132, name: 'Pop' },
  { id: 116, name: 'Hip Hop' },
  { id: 152, name: 'Rock' },
  { id: 165, name: 'R&B' },
  { id: 85, name: 'Alternative' },
];

/*
"id": 518458172,
      "title": "Sweet Child O' Mine",
      "titleShort": "Sweet Child O' Mine",
      "artist": "Guns N' Roses",
      "album": "Appetite For Destruction (Super Deluxe Edition)",
      "cover": "https://cdn-images.dzcdn.net/images/cover/8bfe7b3b0985d9ff0751090fb2b6f73f/500x500-000000-80-0-0.jpg",
      "link": "https://www.deezer.com/track/518458172",
      "preview": "https://cdnt-preview.dzcdn.net/api/1/1/5/9/1/0/59115eec88ea0bc7742eaba93facf49b.mp3?hdnea=exp=1792687859~acl=/api/1/1/5/9/1/0/59115eec88ea0bc7742eaba93facf49b.mp3*~data=user_id=0,application_id=42~hmac=cf7c3f9b16a8dd2f9365cd8e2ba9d68a4254fad17ea97201e01cbe156cef1ad1"
*/

async function deezerGet(url) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Error: ${response.status} status from Deezer.`);
  }

  const body = await response.json();

  if (body.error) {
    // https://rapidapi.com/deezerdevs/api/Deezer/discussions/21000
    // Ran into this
    let error;
    if (body.error.code === 4) {
      error = new Error('Deezer quota limit exceeded');
    } else {
      // General error
      error = new Error(`Deezer error: ${body.error.message}`);
    }
      /*
      Saw this error when something doesn't exist, use 800
      {
        "error": {
          "type": "DataException",
          "message": "no data",
          "code": 800
        }
      }
      */
    error.deezerCode = body.error.code;
    throw error;
  }

  return body;
}

// Based on past experience, fetching groups of tracks can contain invalid ones.
// I want to filter those out too.
async function fetchTracks(genreId) {
  const body = await deezerGet(`https://api.deezer.com/chart/${genreId}/tracks?limit=100`);
  return simplifyTracks(body.data);
}

async function fetchPlaylist(playlistId) {
  const info = await deezerGet(`https://api.deezer.com/playlist/${playlistId}`);

  const allTracks = [];
  let url = `https://api.deezer.com/playlist/${playlistId}/tracks?limit=100`;

  while (url && allTracks.length < MAX_PLAYLIST_TRACKS) {
    const page = await deezerGet(url);
    allTracks.push(...page.data);
    url = page.next;
  }

  return { name: info.title, tracks: simplifyTracks(allTracks) };
}

function parsePlaylistId(link) {
  if (typeof link !== 'string') {
    return null;
  }

  // https://www.deezer.com/playlist/12345
  // AI parsed this, I'm not a regex wizard.
  const match = link.trim().match(/^(?:https?:\/\/)?(?:www\.)?deezer\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?playlist\/(\d+)/i);
  return match ? match[1] : null;
}

// Take the standard shareable playlist link that Deezer spits out and hop twice (with a limit just in case). Also only following Deezer links.
// We SHOULD end up on something like https://www.deezer.com/playlist/12345, which is what we need for the game.
async function resolvePlaylistId(link) {
  const playlistId = parsePlaylistId(link);
  if (playlistId) {
    return playlistId;
  }

  if (typeof link !== 'string' || !/^(?:https?:\/\/)?link\.deezer\.com\/s\/[a-z0-9]+$/i.test(link.trim())) {
    return null;
  }

  let url = link.trim().replace(/^(?:https?:\/\/)?/i, 'https://');

  for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
    // Only Deezer
    if (new URL(url).hostname !== 'link.deezer.com') {
      return null;
    }

    let response;
    try {
      response = await fetch(url, { redirect: 'manual' });
    } catch (err) {
      console.error('Couldn\'t follow the short link: ', err.message);
      return null;
    }

    const location = response.headers.get('location');
    if (!location) {
      return null;
    }

    url = new URL(location, url).href;
    const id = parsePlaylistId(url);
    if (id) {
      return id;
    }
  } 

  return null;
}

function simplifyTracks(data) {
  // Filter out tracks that can't be played. I'm making the assumption that we can find at least 10 valid ones out of 100.
  const playable = data.filter((track) => track.readable !== false && track.preview);

  return playable.map((track) => ({
    id: track.id,
    title: track.title,
    titleShort: track.title_short,
    artist: track.artist.name,
    album: track.album.title,
    cover: track.album.cover_big,
    link: track.link,
    preview: track.preview,
  }));
}

// https://stackoverflow.com/questions/2450954/how-to-randomize-shuffle-a-javascript-array
// Stack Overflow in 2026!
function shuffle(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// The best quick solution. Song variants and re-releases aren't covered.
function removeDuplicates(tracks) {
  const seen = new Set();
  return tracks.filter((track) => {
    const key = `${track.titleShort.toLowerCase()}|${track.artist.toLowerCase()}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function pointsFor(seconds) {
  return SCORE_TIERS.find((tier) => seconds <= tier.maxSeconds).points;
}

// For the 4 choice game mode, this creates the set of 1 correct and 3 incorrect options
function buildChoices(song, tracks) {
  const used = new Set([song.titleShort.toLowerCase()]);
  const wrongTitles = [];

  for (const track of shuffle(tracks)) {
    const key = track.titleShort.toLowerCase();
    if (!used.has(key)) {
      used.add(key);
      wrongTitles.push(track.titleShort);
    }
    // Might make this variable later, but will stick with 4 answers for now.
    if (wrongTitles.length === 3) {
      break;
    }
  }

  return shuffle([song.titleShort, ...wrongTitles]);
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Attuned express server is up and running!' });
});

// Static list of acceptable genres
app.get('/api/genres', (req, res) => {
  res.json(GENRES);
});

// Fetch (playable) tracks.
app.get('/api/genres/:id/tracks', async (req, res) => {
  const genreId = Number(req.params.id);

  // Check if id is a number, and if it belongs to a genre
  if (!Number.isInteger(genreId)) {
    return res.status(400).json({ error: 'Id must be a number' });
  }

  const genre = GENRES.find((g) => g.id === genreId);
  if (!genre) {
    return res.status(404).json({ error: 'Id must belong to known genre' });
  }

  try {
    const tracks = await fetchTracks(genreId);
    res.json({ genre: genre.name, count: tracks.length, tracks });
  } catch (err) {
    console.error('Couldn\'t load tracks: ', err.message);
    res.status(400).json({ error: 'Could not load songs from Deezer' });
  }
});

app.post('/api/games', async (req, res) => {
  const genreId = req.body?.genreId;
  const playlistLink = req.body?.playlistLink;
  let tracks;
  let source;
  let sourceName;

  // User playlist section
  if (playlistLink !== undefined) {
    const playlistId = await resolvePlaylistId(playlistLink);
    if (!playlistId) {
      return res.status(400).json({ error: 'That\'s not a Deezer playlist.' });
    }

    try {
      const playlist = await fetchPlaylist(playlistId);
      tracks = removeDuplicates(playlist.tracks);
      sourceName = playlist.name;
    } catch (err) {

      if (err.deezerCode === 800) {
        return res.status(404).json({ error: 'Playlist not found. Make sure it exists and is public.' });
      }
      console.error('Couldn\'t load playlist: ', err.message);
      return res.status(400).json({ error: 'Could not load songs from Deezer' });
    }

    source = { playlistLink: `https://www.deezer.com/playlist/${playlistId}` };
  } 
  // Genre section
  else {
    // Check if id is a number
    if (!Number.isInteger(genreId)) {
      return res.status(400).json({ error: 'genreId must be a number' });
    }

    const genre = GENRES.find((g) => g.id === genreId);
    if (!genre) {
      return res.status(404).json({ error: 'genreId must belong to known genre' });
    }

    try {
      tracks = removeDuplicates(await fetchTracks(genreId));
    } catch (err) {
      console.error('Couldn\'t create game: ', err.message);
      return res.status(400).json({ error: 'Could not load songs from Deezer' });
    }

    source = { genreId };
    sourceName = genre.name;
  }

  // Need enough tracks to play the game
  if (tracks.length < TOTAL_ROUNDS) {
    return res.status(400).json({
      error: `Only ${tracks.length} playable songs were found, but a game needs at least ${TOTAL_ROUNDS}.`,
    });
  }

  const songs = shuffle(tracks).slice(0, TOTAL_ROUNDS);

  const game = {
    id: crypto.randomUUID(),
    source,
    sourceName,
    songs,
    choices: songs.map((song) => buildChoices(song, tracks)),
    answers: [],
    roundStartTimes: [],
    currentRound: 1,
    score: 0,
    finished: false,
  };

  games.set(game.id, game);

  res.status(201).json({ gameId: game.id, totalRounds: TOTAL_ROUNDS });
});


app.get('/api/games/:id/round', (req, res) => {
  const game = games.get(req.params.id);

  if (!game) {
    return res.status(404).json({ error: 'Game not found' });
  }

  if (game.finished) {
    return res.status(400).json({ error: 'Game is finished' });
  }

  const index = game.currentRound - 1;

  // When the round is created, record the current time to compare to the relative answer time
  if (!game.roundStartTimes[index]) {
    game.roundStartTimes[index] = Date.now();
  }

  res.json({
    roundNumber: game.currentRound,
    totalRounds: TOTAL_ROUNDS,
    score: game.score,
    preview: game.songs[index].preview,
    choices: game.choices[index],
  });
});

app.post('/api/games/:id/guess', (req, res) => {
  const game = games.get(req.params.id);

  if (!game) {
    return res.status(404).json({ error: 'Game not exist' });
  }

  if (game.finished) {
    return res.status(400).json({ error: 'This game has finished already' });
  }

  const roundNumber = req.body?.roundNumber;
  const choice = req.body?.choice;
  const index = game.currentRound - 1;

  // Validate request body
  if (roundNumber !== game.currentRound) {
    return res.status(400).json({ error: 'Wrong round number' });
  }

  if (choice !== null && !game.choices[index].includes(choice)) {
    return res.status(400).json({ error: 'Choice must be one of the options' });
  }

  const reportedSeconds = req.body?.secondsPlayed;
  if (typeof reportedSeconds !== 'number' || reportedSeconds < 0) {
    return res.status(400).json({ error: 'secondsPlayed needs to be 0 or greater' });
  }

  const realSeconds = (Date.now() - game.roundStartTimes[index]) / 1000;
  const secondsPlayed = Math.min(reportedSeconds, realSeconds);

  // Correct song for the round
  const song = game.songs[index];

  // Compare to submitted song
  const correct = choice === song.titleShort;

  const points = correct ? pointsFor(secondsPlayed) : 0;

  game.score += points;
  game.answers[index] = { choice, correct, points, secondsPlayed };

  res.json({
    correct,
    points,
    score: game.score,
    secondsPlayed: Math.round(secondsPlayed * 10) / 10,
    song: {
      title: song.title,
      artist: song.artist,
      album: song.album,
      cover: song.cover,
      link: song.link,
    },
  });
});

app.post('/api/games/:id/next', (req, res) => {
  const game = games.get(req.params.id);

  if (!game) {
    return res.status(404).json({ error: 'Game not found!' });
  }

  if (game.finished) {
    return res.status(400).json({ error: 'This game is finished.' });
  }

  if (req.body?.roundNumber !== game.currentRound) {
    return res.status(400).json({ error: 'Wrong round number' });
  }

  if (game.currentRound === TOTAL_ROUNDS) {
    game.finished = true;
  } else {
    game.currentRound += 1;
  }

  res.json({ finished: game.finished, roundNumber: game.currentRound });
});

app.get('/api/games/:id/results', (req, res) => {
  const game = games.get(req.params.id);

  if (!game) {
    return res.status(404).json({ error: 'Couldn\'t find the game' });
  }

  if (!game.finished) {
    return res.status(400).json({ error: 'This game is not finished yet...' });
  }


  const songs = game.songs.map((song, index) => {
    const answer = game.answers[index];
    return {
      roundNumber: index + 1,
      title: song.title,
      artist: song.artist,
      cover: song.cover,
      link: song.link,
      choice: answer ? answer.choice : null,
      correct: answer ? answer.correct : false,
      points: answer ? answer.points : 0,
    };
  });

  const correctCount = songs.filter((song) => song.correct).length;

  res.json({
    source: game.source,
    sourceName: game.sourceName,
    totalRounds: TOTAL_ROUNDS,
    score: game.score,
    correctCount,
    accuracy: Math.round((correctCount / TOTAL_ROUNDS) * 100),
    songs,
  });
  
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use(express.static(CLIENT_DIR));

app.get('/{*splat}', (req, res) => {
  res.sendFile('index.html', { root: CLIENT_DIR });
});

app.listen(PORT, () => {
  console.log(`Listening: http://localhost:${PORT}`);
});

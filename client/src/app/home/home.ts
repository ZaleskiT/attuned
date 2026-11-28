import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiService, GameSource, Genre } from '../api.service';

@Component({
  selector: 'app-home',
  templateUrl: './home.html',
  styleUrl: './home.css',
})
export class Home implements OnInit {
  private api = inject(ApiService);
  private router = inject(Router);
  protected readonly genres = signal<Genre[]>([]);
  protected readonly selectedGenreId = signal<number | null>(null);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal('');
  protected readonly starting = signal(false);
  protected readonly startError = signal('');

  
  ngOnInit() {
    // Populate genre list
    this.api.getGenres().subscribe({
      next: (genres) => {
        this.genres.set(genres);
        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('There was an error loading the genre list.');
        this.loading.set(false);
      },
    });
  }

  selectGenre(id: number) {
    this.selectedGenreId.set(id);
  }

  start() {
    const genreId = this.selectedGenreId();
    if (genreId === null) {
      return;
    }

    this.startGame({ genreId });
  }

  startPlaylist(link: string) {
    if (!link.trim()) {
      this.startError.set('Please paste a Deezer playlist link.');
      return;
    }

    this.startGame({ playlistLink: link });
  }

  private startGame(source: GameSource) {
    this.starting.set(true);
    this.startError.set('');

    this.api.createGame(source).subscribe({
      next: (game) => {
        this.router.navigate(['/play', game.gameId]);
      },
      error: (err) => {
        this.startError.set(err.error?.error ?? 'Game couldn\t start.');
        this.starting.set(false);
      },
    });
  }

}


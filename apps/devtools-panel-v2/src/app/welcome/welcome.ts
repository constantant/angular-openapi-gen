import { Component } from '@angular/core';
import { S } from '../strings';

/**
 * The page opened once, when the extension is installed: where to find it, and how to start, for someone who
 * tests an app and for a developer. It talks to nothing: the side panel does the work.
 */
@Component({
  selector: 'app-welcome',
  templateUrl: './welcome.html',
  styleUrl: './welcome.less',
})
export class Welcome {
  protected readonly S = S;
}

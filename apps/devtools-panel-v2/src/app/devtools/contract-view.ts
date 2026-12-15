import { Component, inject } from '@angular/core';
import { CONTRACT_STORE } from '../contract-store';
import { S } from '../strings';

/**
 * The contract between the app's API and its spec: per operation of the site's packs, the real answers seen and
 * those that did not fit the response schema (with the last one's problems), and the situations whose own answers
 * no longer fit their pack's schemas.
 */
@Component({
  selector: 'app-contract-view',
  templateUrl: './contract-view.html',
  styleUrl: './contract-view.less',
})
export class ContractView {
  protected readonly S = S;
  protected readonly contract = inject(CONTRACT_STORE);
}

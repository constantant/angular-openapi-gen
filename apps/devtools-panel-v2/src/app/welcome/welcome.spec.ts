import { TestBed } from '@angular/core/testing';
import { Welcome } from './welcome';

describe('Welcome', () => {
  it('says where to start, for testers and developers, and links the demo', async () => {
    const fixture = TestBed.createComponent(Welcome);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('h1')?.textContent).toBe('API Mocks is installed');
    expect(el.querySelectorAll('[data-testid="welcome-steps"] li').length).toBe(
      4,
    );
    expect(
      el.querySelector('[data-testid="welcome-demo"] a')?.getAttribute('href'),
    ).toBe('https://petstore3.swagger.io/');
    expect(el.textContent).toContain('API Mocks v2 tab');
  });
});

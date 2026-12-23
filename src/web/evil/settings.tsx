import { useRef } from 'react';
import { Dialog, DialogContent, DialogTitle } from '../ui/ui';
import { SettingRow } from '../ui/setting-row';
import { EvilIcon } from './icon';
import '../components/account-settings.css';
import '../components/account-region.css';

export default function EvilSettings({ onClose }: { onClose(): void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const build = import.meta.env?.VITE_EVIL_BUILD || 'Local build';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="account-settings settings-dialog"
        initialFocus={() => heading.current}
        finalFocus={false}
      >
        <DialogTitle className="sr-only">Evil Settings</DialogTitle>
        <nav className="settings-nav" aria-label="Evil Settings sections">
          <ul>
            <li>
              <a
                href="/evil-settings"
                className="settings-nav-item"
                aria-current="page"
                onClick={(event) => {
                  event.preventDefault();
                  heading.current?.focus();
                }}
              >
                <EvilIcon />
                <span>General</span>
              </a>
            </li>
          </ul>
        </nav>
        <div className="settings-main">
          <div className="settings-scroll">
            <div className="account-settings-body">
              <section className="settings-category" aria-labelledby="evil-general">
                <h2 id="evil-general" tabIndex={-1} ref={heading}>
                  General
                </h2>
                <section className="account-region" aria-labelledby="evil-about">
                  <h3 id="evil-about">About Evil Nod</h3>
                  <SettingRow
                    label="Build"
                    description="Evil Nod is an independent fork of Nod by n8n."
                  >
                    {build}
                  </SettingRow>
                  <SettingRow
                    label="Project"
                    description={
                      <>
                        <a
                          href="https://github.com/mark3labs/evil-nod"
                          target="_blank"
                          rel="noreferrer"
                        >
                          Source code
                        </a>{' '}
                        ·{' '}
                        <a
                          href="https://github.com/mark3labs/evil-nod/releases"
                          target="_blank"
                          rel="noreferrer"
                        >
                          Release notes
                        </a>
                      </>
                    }
                  />
                </section>
              </section>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import Link from "next/link";

import { legalLinks } from "./legal/legal-documents";
import { getCityHref } from "./lib/city-catalog";
import styles from "./site-footer.module.css";

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={`page ${styles.inner}`}>
        <div className={styles.intro}>
          <div className={styles.brand}>BikeTrips</div>
          <p>Афиша совместных велопоездок и покатушек в вашем городе.</p>
        </div>
        <div className={styles.cities}>
          <p>Города</p>
          <nav className={styles.cityLinks} aria-label="Велопоездки по городам">
            <Link href={getCityHref("moscow")}>Велопоездки в Москве</Link>
            <Link href={getCityHref("saint-petersburg")}>Велопоездки в Санкт-Петербурге</Link>
          </nav>
        </div>
        <div className={styles.legal}>
          <p>Документы</p>
          <nav className={styles.legalLinks} aria-label="Юридическая информация">
            {legalLinks.map((link) => (
              <Link href={link.href} key={link.href}>
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}

import Link from "next/link";
import LogoSvg from "./LogoSvg";

/**
 * Footer: site-wide footer with brand, navigation, license, and copyright.
 */
export default function Footer() {
  return (
    <footer className="footer container">
      <div className="footer-brand">
        <LogoSvg size={18} />
        UndoLog by UndoBase
      </div>
      <ul className="footer-links">
        <li><Link href="/product">How it works</Link></li>
        <li><Link href="/docs">Docs</Link></li>
        <li><a href="https://github.com/UndoBase/UndoLog/blob/main/CHANGELOG.md" target="_blank" rel="noopener noreferrer">Changelog</a></li>
        <li><a href="https://github.com/UndoBase/UndoLog" target="_blank" rel="noopener noreferrer">GitHub</a></li>
      </ul>
      <span className="footer-copyright">Apache-2.0 · &copy; 2026 UndoBase</span>
    </footer>
  );
}

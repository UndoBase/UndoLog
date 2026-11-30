import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";

export default function NotFound() {
  return (
    <>
      <Navbar />
      <main className="mk-main">
        <section className="mk-hero">
          <div className="mk-wrap">
            <p className="mk-eyebrow">404</p>
            <h1 className="mk-h1">This page does not exist.</h1>
            <p className="mk-lead" style={{ marginTop: 20 }}>
              The link may be out of date, or the page may have moved.
            </p>
            <div className="mk-actions">
              <Link href="/" className="mk-btn mk-btn-primary">Home</Link>
              <Link href="/docs" className="mk-btn">Documentation</Link>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

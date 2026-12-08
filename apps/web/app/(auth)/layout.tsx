import css from './auth.module.css';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth-wrap">
      <div className="auth-card stack loose">
        <div className={`an-brand ${css.brand}`}>
          <span className="mk" aria-hidden />
          <span className="wm" role="img" aria-label="ANANDA" />
        </div>
        {children}
      </div>
    </main>
  );
}

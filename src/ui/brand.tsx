import pkg from '../../package.json';

const base = import.meta.env.BASE_URL;
const ALT = 'Крымский ветеринарный госпиталь';
export const APP_VERSION = pkg.version;
export const APP_NAME = 'Лист ОРИТ';

/** Плоский знак 28–32 px для светлой шапки списка; белый — для тёмной. */
export function BrandMark() {
  return (
    <span className="brand-mark-wrap" role="img" aria-label={ALT}>
      <img className="brand-mark light-only" src={`${base}brand/mark-flat.svg`} width={32} height={32} alt="" />
      <img className="brand-mark dark-only" src={`${base}brand/mark-white.svg`} width={32} height={32} alt="" />
    </span>
  );
}

/** Полный логотип: цветной на светлом, белый на тёмном, без подложки. */
export function BrandLogo() {
  return (
    <span className="brand-logo-wrap" role="img" aria-label={ALT}>
      <img className="brand-logo light-only" src={`${base}brand/logo-full.svg`} alt="" />
      <img className="brand-logo dark-only" src={`${base}brand/logo-full-white.svg`} alt="" />
    </span>
  );
}

/** Цветной логотип на экране входа. */
export function BrandLoginLogo() {
  return (
    <div className="brand-login-logo">
      <img src={base + 'brand/logo-full.svg'} alt={ALT} />
    </div>
  );
}

/** Низ Настроек: «О программе», логотип по центру ≥240 px и версия модуля. */
export function BrandAbout() {
  return (
    <section className="about-brand" aria-label="О программе">
      <div className="about-brand-h">О программе</div>
      <BrandLogo />
      <div className="about-ver">{APP_NAME} · версия {APP_VERSION}</div>
    </section>
  );
}

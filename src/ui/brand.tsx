const base = import.meta.env.BASE_URL;
const ALT = 'Крымский ветеринарный госпиталь';

/** Плоский знак 28–32 px для светлой шапки списка; белый — для тёмной. */
export function BrandMark() {
  return (
    <span className="brand-mark-wrap" role="img" aria-label={ALT}>
      <img className="brand-mark light-only" src={`${base}brand/mark-flat.svg`} width={32} height={32} alt="" />
      <img className="brand-mark dark-only" src={`${base}brand/mark-white.svg`} width={32} height={32} alt="" />
    </span>
  );
}

/** Полный логотип для Настроек: цветной на светлом, белый на тёмном, без подложки. */
export function BrandLogo() {
  return (
    <span className="brand-logo-wrap" role="img" aria-label={ALT}>
      <img className="brand-logo light-only" src={`${base}brand/logo-full.svg`} alt="" />
      <img className="brand-logo dark-only" src={`${base}brand/logo-full-white.svg`} alt="" />
    </span>
  );
}

declare module 'arabic-persian-reshaper' {
  export const ArabicShaper: { convertArabic(text: string): string };
  export const PersianShaper: { convertArabic(text: string): string };
  const reshaper: {
    ArabicShaper: { convertArabic(text: string): string };
    PersianShaper: { convertArabic(text: string): string };
  };
  export default reshaper;
}

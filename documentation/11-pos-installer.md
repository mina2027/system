# نشر مثبت تطبيق نقطة البيع

تظهر صفحة **تنزيل تطبيق نقطة البيع** في قائمة ERP للمستخدم الذي يملك صلاحية `devices.read`. تدعم النسخة الحالية مثبت Windows بصيغة NSIS.

## تجهيز نسخة للنشر

على جهاز Windows من جذر المستودع، شغّل:

```bash
npm run package:win -w @erp/pos-desktop
```

ينشئ الأمر مثبت NSIS داخل `apps/pos-desktop/release` ثم ينسخه بالاسم الثابت `apps/web/public/downloads/pos-desktop-setup.exe`.

بعدها ابنِ وانشر واجهة الويب كالمعتاد. في Docker Compose:

```bash
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d --build
```

يضم بناء Vite الملف الموجود في `apps/web/public` داخل ملفات الويب، ويكون رابط التنزيل `/downloads/pos-desktop-setup.exe`. إذا لم يُجهز المثبت قبل بناء الويب، ستوضح الصفحة أنه غير متاح وتظل خانة التنزيل معطلة.

## تحديث المثبت

أعد تشغيل أمر `package:win` على نسخة التطبيق المطلوبة، ثم أعد بناء ونشر خدمة الويب. لا ترفع ملف المثبت إلى نظام الملفات العام؛ الملف المخصص للتوزيع يوضع فقط في مجلد `apps/web/public/downloads`.

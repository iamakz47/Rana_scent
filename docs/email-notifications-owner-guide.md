# دليل إشعارات الطلبات بالبريد — Order email guide

<div dir="rtl" lang="ar">

## بالعربية

### ماذا يحدث عند وصول طلب؟
- **الدفع عند الاستلام:** تصلك رسالة فور تسجيل الطلب.
- **الدفع الإلكتروني:** تصلك رسالة فقط بعد أن تؤكد بوابة الدفع أن المبلغ دُفع فعلًا.
- لا تصلك رسالة للطلبات غير المدفوعة أو الفاشلة أو المتروكة، ولا تصلك رسالتان لنفس الطلب.
- في الرسالة: رقم الطلب، الوقت بتوقيت الكويت، بيانات العميل والعنوان، المنتجات مع الألوان والأحجام والعطور المجانية والعروض، الخصم والتوصيل والإجمالي، طريقة الدفع وحالته، ملاحظة العميل، وزر **«عرض الطلب»**.

### أين أتحكم بالإشعارات؟
لوحة الإدارة ← **الإعدادات** ← **إشعارات البريد**:
1. **البريد الرئيسي للإشعارات:** اكتب بريدك واضغط **حفظ**.
2. **مستلمون إضافيون:** اضغط «إضافة عنوان آخر» (حتى 5 عناوين)، مثل شريك أو موظف.
3. **لغة الرسائل:** العربية أو الإنجليزية.
4. **«أرسل لي بريدًا عند كل طلب جديد»:** أزل العلامة لإيقاف الإشعارات مؤقتًا.
5. **إرسال رسالة تجريبية:** للتأكد أن الرسائل تصل. انتظر دقيقة؛ يجب أن تظهر الحالة «سُلِّمت بنجاح» وتجد الرسالة في بريدك (راجع مجلد الرسائل غير المرغوبة أول مرة).

لا تحتاج لأي مبرمج لتغيير المستلمين.

### ماذا تعني الحالات؟
| الحالة | المعنى |
| --- | --- |
| بانتظار الإرسال / قيد الإرسال | ستُرسل خلال دقيقة |
| أُرسلت | استلمها مزوّد البريد (Resend) |
| سُلِّمت بنجاح | وصلت إلى صندوق البريد |
| تأخر مؤقتًا | مشكلة مؤقتة؛ يعيد النظام المحاولة تلقائيًا |
| رُفضت / محظورة | العنوان غير صحيح أو يرفض البريد — صحّح العنوان |
| فشلت | لم تُرسل — اقرأ السبب تحتها واضغط **إعادة المحاولة** |

### إذا ظهر تنبيه أحمر في لوحة الإدارة
اضغط «فتح إعدادات الإشعارات» واقرأ السبب المكتوب. الطلبات **لا تتأثر أبدًا** بمشكلات البريد، والرسائل محفوظة ولا تضيع:
- **«انتهت الحصة»:** وصلت للحد المجاني في Resend. الرسائل تُرسل تلقائيًا عند تجدد الحصة، أو قم بترقية الخطة (20$ شهريًا).
- **«غير مُعدّة على الخادم» أو «المفتاح غير صالح» أو «النطاق غير موثّق»:** تواصل مع المطوّر وأرسل له نص التنبيه.
- **«فشلت»:** اضغط «إعادة المحاولة» بعد قراءة السبب.

مهم: احتفظ بحسابات Resend والنطاق (الدومين) وVercel وSupabase باسم الشركة وبريدها، وجدّد النطاق قبل انتهائه، وإلا تتوقف الرسائل.

</div>

## In English

### What happens when an order arrives?
- **Cash on delivery:** you get an email as soon as the order is placed.
- **Online payment:** you get an email only after the payment provider confirms the money was actually paid.
- No email for unpaid, failed or abandoned checkouts, and never two emails for the same order.
- The email shows the order number, Kuwait time, customer details and address, products with colours, sizes, free fragrances and offers, discount, delivery and total, payment method and status, the customer's note, and a **View order** button.

### Where do I control it?
Admin → **Settings** → **Email notifications**:
1. **Main notification email:** type your address and press **Save**.
2. **Additional recipients:** "Add another address" (up to 5), e.g. a partner or staff member.
3. **Email language:** Arabic or English.
4. **"Email me about every new order":** untick to pause notifications.
5. **Send test email:** checks that emails arrive. Wait a minute: the status should become **Delivered** and the email should be in your inbox (check spam the first time).

You never need a developer to change who receives the emails.

### What do the statuses mean?
| Status | Meaning |
| --- | --- |
| Waiting to send / Sending | Goes out within a minute |
| Sent | The email service (Resend) accepted it |
| Delivered | It reached the mailbox |
| Temporarily delayed | A temporary problem; retried automatically |
| Bounced / Blocked | The address is wrong or refuses mail — correct it |
| Failed | Not sent — read the reason under it and press **Retry** |

### If a red warning appears in the admin
Press "Open notification settings" and read the reason. **Orders are never
affected** by email problems, and emails are kept, not lost:
- **"Quota used up":** the free Resend allowance is used. Emails go out when it resets, or upgrade the plan ($20/month).
- **"Not set up on the server", "API key is invalid" or "domain isn't verified":** contact your developer and send them the warning text.
- **"Failed":** press Retry after reading the reason.

Important: keep the Resend, domain, Vercel and Supabase accounts in the
business's name and email, and renew the domain before it expires, or emails
will stop.

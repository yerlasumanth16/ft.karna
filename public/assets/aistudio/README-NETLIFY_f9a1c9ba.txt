FT KARNA — NETLIFY FIXED VERSION

Deploy the CONTENTS of this Karna folder to Netlify (or drag this folder into Netlify Drop).

Fixed:
- Windows D:\FT Karna Website\... paths changed to relative paths.
- Missing Bike shoot.mov reference changed to the bundled Car shoot.MP4 as a temporary sample.
- Removed the missing bike-poster.jpg dependency.
- Fixed package home link.
- Fixed static links that pointed to PHP-only pages.

IMPORTANT:
The ZIP you supplied contains 3 MP4 videos: Car shoot.MP4, Wedding shoot.MP4, Birthday Shoot.MP4.
If you want the actual Bike Delivery Reel, upload Bike shoot.MP4 and replace the first video source in karna2.html.
PHP (db.php/login.php/etc.) does not execute on Netlify static hosting; those backend functions need a PHP/MySQL server.

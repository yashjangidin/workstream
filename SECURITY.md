# Security

Found a problem? Write to the support address on the website's privacy page. Please do not open a public issue.

- Owners sign in with Firebase Authentication. The server reads the company from the verified sign-in, never from what the browser sends.
- Each computer gets its own key with a setup code. The server checks both against fingerprints. It keeps the code encrypted, only to send an invitation again. A code can be made anew and a computer removed at any time.
- The app encrypts its key with the Windows account of the employee.
- The database refuses every direct access; only the server reads and writes it.
- Requests are limited per sign-in and per address. The server and website send strict security headers.
- Changes by the owner are written to a history. Owners can download and delete everything themselves.

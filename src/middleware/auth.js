function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  return next();
}

function redirectIfAuthenticated(req, res, next) {
  if (req.session.user) {
    return res.redirect('/');
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user) {
    return res.redirect('/login');
  }

  if (req.session.user.role !== 'admin') {
    req.session.error = 'Acesso restrito ao administrador.';
    return res.redirect('/');
  }

  return next();
}

module.exports = { requireAuth, requireAdmin, redirectIfAuthenticated };

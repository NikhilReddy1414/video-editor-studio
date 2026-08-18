from fastapi.templating import Jinja2Templates

templates = Jinja2Templates(directory="templates")
templates.env.cache = {}  # plain dict bypasses Jinja2 LRUCache + Python 3.14 compatibility

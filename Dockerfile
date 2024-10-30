# Start with the Wiki.js base image
FROM ghcr.io/requarks/wiki:latest

# Expose the Wiki.js port
EXPOSE 3000

# Environment variables to configure the external PostgreSQL connection
# ENV DB_PASS=ZhGdRdt5JQJDKUHA7sndyE2ZlW6aBxSd

# Start the Wiki.js server
CMD ["node", "server"]
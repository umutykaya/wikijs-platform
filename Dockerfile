# Start with the Wiki.js base image
FROM ghcr.io/requarks/wiki:latest

# Expose the Wiki.js port
EXPOSE 3000

# Environment variables to configure the external PostgreSQL connection
ARG DB_PASS
ENV DB_PASS=${DB_PASS}

# Start the Wiki.js server
CMD ["node", "server"]
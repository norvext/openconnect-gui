#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <openconnect.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/resource.h>
#include <unistd.h>

#define OPENCONNECT_API(X) \
    X(init_ssl) \
    X(vpninfo_new) \
    X(vpninfo_free) \
    X(set_protocol) \
    X(set_system_trust) \
    X(parse_url) \
    X(obtain_cookie) \
    X(set_option_value) \
    X(check_peer_cert_hash) \
    X(get_peer_cert_hash) \
    X(get_connect_url) \
    X(get_dnsname) \
    X(get_hostname) \
    X(get_cookie) \
    X(clear_cookie)

static struct {
#define DECLARE(name) __typeof__(&openconnect_##name) name;
    OPENCONNECT_API(DECLARE)
#undef DECLARE
} api;

struct attempt {
    struct openconnect_info *vpn;
    const char *url;
    const char *group;
    const char *pin;
    const char *username;
    const char *password;
    const char *error;
    bool group_applied;
    bool password_submitted;
    bool code_submitted;
    bool password_only;
};

// Each frame starts with a tag and carries a fixed number of length-prefixed fields.
enum {
    MAX_FIELD_BYTES = 65536,
    MAX_INSTRUCTION_BYTES = 16384,
    START = 'I',
    PASSWORD_ONLY = 'P',
    CODE = 'C',
    AMBIGUOUS = 'A',
    METHOD = 'M',
    CANCEL = 'X',
    SUCCESS = 'S',
    ERROR = 'E',
};

static bool read_exact(void *buffer, size_t size)
{
    char *cursor = buffer;
    while (size > 0) {
        ssize_t length = read(STDIN_FILENO, cursor, size);
        if (length < 0 && errno == EINTR)
            continue;
        if (length <= 0)
            return false;
        cursor += length;
        size -= (size_t)length;
    }
    return true;
}

static bool write_exact(const void *buffer, size_t size)
{
    const char *cursor = buffer;
    while (size > 0) {
        ssize_t length = write(STDOUT_FILENO, cursor, size);
        if (length < 0 && errno == EINTR)
            continue;
        if (length <= 0)
            return false;
        cursor += length;
        size -= (size_t)length;
    }
    return true;
}

static char *read_field(void)
{
    uint32_t length;
    if (!read_exact(&length, sizeof(length)))
        return NULL;
    length = ntohl(length);
    if (length >= MAX_FIELD_BYTES)
        return NULL;

    char *value = malloc((size_t)length + 1);
    if (!value)
        return NULL;
    if (!read_exact(value, length) || memchr(value, '\0', length)) {
        memset_s(value, length, 0, length);
        free(value);
        return NULL;
    }
    value[length] = '\0';
    return value;
}

static bool write_frame(char tag, size_t count, const char *const fields[])
{
    for (size_t index = 0; index < count; ++index) {
        if (strlen(fields[index]) >= MAX_FIELD_BYTES)
            return false;
    }
    if (!write_exact(&tag, sizeof(tag)))
        return false;
    for (size_t index = 0; index < count; ++index) {
        size_t size = strlen(fields[index]);
        uint32_t length = htonl((uint32_t)size);
        if (!write_exact(&length, sizeof(length)) || !write_exact(fields[index], size))
            return false;
    }
    return true;
}

static void clear_field(char *value)
{
    if (value) {
        size_t size = strlen(value);
        memset_s(value, size, 0, size);
        free(value);
    }
}

static bool is_name(const char *value, const char *name)
{
    return value && strcasecmp(value, name) == 0;
}

static bool is_code_name(const char *name)
{
    static const char *const names[] = {
        "otp", "totp", "passcode", "otp_code", "token_code", "verification_code",
        "one_time_password", "one_time_code",
    };
    for (size_t index = 0; index < sizeof(names) / sizeof(*names); ++index) {
        if (is_name(name, names[index]))
            return true;
    }
    return false;
}

static int reject_form(struct attempt *attempt, const char *error)
{
    attempt->error = error;
    return OC_FORM_RESULT_ERR;
}

static int apply_group(struct attempt *attempt, struct oc_form_opt_select *group, int current)
{
    if (!group)
        return OC_FORM_RESULT_OK;
    if (current < 0 || current >= group->nr_choices)
        return reject_form(attempt, "group");

    int selected = current;
    if (*attempt->group) {
        selected = -1;
        for (int index = 0; index < group->nr_choices; ++index) {
            const struct oc_choice *choice = group->choices[index];
            if (is_name(choice->name, attempt->group)) {
                selected = index;
                break;
            }
            if (selected == -1 && is_name(choice->label, attempt->group))
                selected = index;
        }
        if (selected < 0)
            return reject_form(attempt, "group");
    }
    if (api.set_option_value(&group->form, group->choices[selected]->name) != 0)
        return reject_form(attempt, "group");
    attempt->group_applied = true;
    return selected == current ? OC_FORM_RESULT_OK : OC_FORM_RESULT_NEWGROUP;
}

static void append_instruction(char *buffer, size_t capacity, const char *text)
{
    if (!text || !*text)
        return;
    size_t used = strlen(buffer);
    snprintf(buffer + used, capacity - used, "%s%s", used ? "\n" : "", text);
}

static const char *selected_choice(const struct oc_form_opt_select *choices, const char *answer)
{
    char *end;
    errno = 0;
    long number = strtol(answer, &end, 10);
    if (!errno && end != answer && *end == '\0' && number > 0 && number <= choices->nr_choices)
        return choices->choices[number - 1]->name;
    return NULL;
}

static int request_answer(struct attempt *attempt, const struct oc_auth_form *form,
                          struct oc_form_opt *option, char request, bool *code)
{
    const struct oc_form_opt_select *choices = NULL;
    char instruction[MAX_INSTRUCTION_BYTES] = "";
    append_instruction(instruction, sizeof(instruction), form->banner);
    append_instruction(instruction, sizeof(instruction), form->message);
    append_instruction(instruction, sizeof(instruction), form->error);
    append_instruction(instruction, sizeof(instruction), option->label);

    if (option->type == OC_FORM_OPT_SELECT) {
        choices = (const struct oc_form_opt_select *)option;
        if (choices->nr_choices <= 0)
            return reject_form(attempt, "unsupported");
        for (int index = 0; index < choices->nr_choices; ++index) {
            const struct oc_choice *choice = choices->choices[index];
            size_t used = strlen(instruction);
            snprintf(instruction + used, sizeof(instruction) - used, "\n%d. %s",
                     index + 1, choice->label ? choice->label : choice->name);
        }
    }

    const char *fields[] = {instruction};
    for (;;) {
        char reply;
        if (!write_frame(request, 1, fields) || !read_exact(&reply, sizeof(reply)) || reply == CANCEL)
            return OC_FORM_RESULT_CANCELLED;
        if ((reply != CODE && reply != METHOD) || (request != AMBIGUOUS && reply != request))
            return reject_form(attempt, "input");

        char *answer = read_field();
        if (!answer || !*answer) {
            clear_field(answer);
            return reject_form(attempt, "input");
        }
        const char *value = choices ? selected_choice(choices, answer) : answer;
        if (!value) {
            clear_field(answer);
            continue;
        }
        int result = api.set_option_value(option, value);
        clear_field(answer);
        if (result != 0)
            return reject_form(attempt, "gateway");
        *code = reply == CODE;
        return OC_FORM_RESULT_OK;
    }
}

static bool skips_field(const struct oc_form_opt *option, const struct oc_auth_form *form)
{
    return (option->flags & OC_FORM_OPT_IGNORE) || option->type == OC_FORM_OPT_HIDDEN ||
           (form->authgroup_opt && option == &form->authgroup_opt->form);
}

static bool is_username(const struct oc_form_opt *option)
{
    return option->type == OC_FORM_OPT_TEXT &&
           (is_name(option->name, "username") || is_name(option->name, "secondary_username"));
}

static bool asks_for_method(const char *text)
{
    if (!text)
        return false;
    return (strcasestr(text, "choose ") || strcasestr(text, "select ") || strcasestr(text, "pick ")) &&
           (strcasestr(text, "method") || strcasestr(text, "option"));
}

static char response_type(const struct oc_auth_form *form, const struct oc_form_opt *option,
                          bool password_context)
{
    if (option->type == OC_FORM_OPT_SELECT)
        return METHOD;
    if (option->type != OC_FORM_OPT_PASSWORD && option->type != OC_FORM_OPT_TEXT)
        return 0;

    // Generic challenge fields are also used for method menus.
    if (is_name(option->name, "answer") || is_name(option->name, "response") ||
        is_name(option->name, "challenge_response"))
        return AMBIGUOUS;
    if (is_name(option->name, "verification_method") || is_name(option->name, "auth_method"))
        return METHOD;
    if (is_code_name(option->name) ||
        (password_context && is_name(option->name, "secondary_password")) ||
        (password_context && is_code_name(form->auth_id) && is_name(option->name, "password"))) {
        if (asks_for_method(form->message) || asks_for_method(form->banner) ||
            asks_for_method(option->label) || is_name(option->label, "Verification method:") ||
            is_name(option->label, "Verification method"))
            return AMBIGUOUS;
        return CODE;
    }
    if (is_name(form->auth_id, "challenge") && is_name(option->name, "password"))
        return AMBIGUOUS;
    return 0;
}

static int process_form(void *data, struct oc_auth_form *form)
{
    struct attempt *attempt = data;
    for (const struct oc_form_opt *option = form->opts; option; option = option->next) {
        if (option->type == OC_FORM_OPT_SSO_TOKEN || option->type == OC_FORM_OPT_SSO_USER) {
            // OpenConnect can start a browser after the form callback returns an error.
            const char *fields[] = {"unsupported"};
            write_frame(ERROR, 1, fields);
            _Exit(EXIT_FAILURE);
        }
    }

    struct oc_form_opt *primary = NULL;
    struct oc_form_opt *response = NULL;
    char request = 0;
    bool has_username = false;
    int group_result = apply_group(attempt, form->authgroup_opt, form->authgroup_selection);
    if (group_result != OC_FORM_RESULT_OK)
        return group_result;

    for (struct oc_form_opt *option = form->opts; option; option = option->next) {
        if (skips_field(option, form))
            continue;
        if (is_username(option))
            has_username = true;
        if (option->type == OC_FORM_OPT_PASSWORD && is_name(option->name, "password")) {
            if (primary)
                return reject_form(attempt, "unsupported");
            primary = option;
        }
    }
    if (is_name(form->auth_id, "challenge") || is_code_name(form->auth_id))
        primary = NULL;

    for (struct oc_form_opt *option = form->opts; option; option = option->next) {
        if (skips_field(option, form) || option == primary || is_username(option))
            continue;
        if (response)
            return reject_form(attempt, "unsupported");
        request = response_type(form, option, primary || attempt->password_submitted);
        if (!request)
            return reject_form(attempt, "unsupported");
        response = option;
    }
    if (!response && ((primary && attempt->password_submitted) || (form->error && *form->error)))
        return reject_form(attempt, "rejected");
    if (!primary && !has_username && !response && !form->authgroup_opt)
        return reject_form(attempt, "unsupported");

    for (struct oc_form_opt *option = form->opts; option; option = option->next) {
        if (skips_field(option, form))
            continue;
        if (option == primary && api.set_option_value(option, attempt->password) != 0)
            return reject_form(attempt, "gateway");
        // The selected group can prescribe the secondary username.
        if (is_username(option) && !option->_value &&
            api.set_option_value(option, attempt->username) != 0)
            return reject_form(attempt, "gateway");
    }

    bool code = false;
    if (response) {
        if (attempt->password_only)
            return reject_form(attempt, "unsupported");
        int result = request_answer(attempt, form, response, request, &code);
        if (result != OC_FORM_RESULT_OK)
            return result;
    }
    attempt->code_submitted |= code;
    attempt->password_submitted |= primary != NULL;
    return OC_FORM_RESULT_OK;
}

static int validate_certificate(void *data, const char *reason)
{
    (void)reason;
    struct attempt *attempt = data;
    if (*attempt->pin && api.check_peer_cert_hash(attempt->vpn, attempt->pin) == 0)
        return 0;
    attempt->error = "certificate";
    return -1;
}

static void discard_progress(void *data, int level, const char *format, ...)
{
    (void)data;
    (void)level;
    (void)format;
}

static bool match_resolved_address(char *resolve, size_t size, struct openconnect_info *vpn)
{
    const char *name = api.get_dnsname(vpn);
    const char *address = api.get_hostname(vpn);
    if (!name || !*name || !address || !*address || is_name(name, address) || strchr(name, ':'))
        return true;

    size_t length = strlen(address);
    if (length > 2 && address[0] == '[' && address[length - 1] == ']') {
        ++address;
        length -= 2;
    }
    if (length > INET6_ADDRSTRLEN)
        return false;
    char ip[INET6_ADDRSTRLEN + 1];
    memcpy(ip, address, length);
    ip[length] = '\0';

    struct in6_addr parsed;
    if (inet_pton(AF_INET, ip, &parsed) != 1 && inet_pton(AF_INET6, ip, &parsed) != 1)
        return false;
    int written = snprintf(resolve, size, "%s:%s", name, ip);
    return written >= 0 && (size_t)written < size;
}

static bool report_authenticated(struct attempt *attempt)
{
    if (!attempt->password_only && !attempt->code_submitted) {
        attempt->error = "second-factor";
        return false;
    }
    if (!attempt->password_submitted) {
        attempt->error = "password";
        return false;
    }
    if (*attempt->group && !attempt->group_applied) {
        attempt->error = "group";
        return false;
    }
    if (*attempt->pin && api.check_peer_cert_hash(attempt->vpn, attempt->pin) != 0) {
        attempt->error = "certificate";
        return false;
    }
    const char *endpoint = api.get_connect_url(attempt->vpn);
    const char *certificate = api.get_peer_cert_hash(attempt->vpn);
    const char *cookie = api.get_cookie(attempt->vpn);
    char resolve[1024] = "";
    if (!endpoint || strncmp(endpoint, "https://", 8) != 0 || !certificate || !*certificate ||
        !cookie || !*cookie || strpbrk(cookie, "\r\n") ||
        !match_resolved_address(resolve, sizeof(resolve), attempt->vpn))
        return false;

    const char *fields[] = {endpoint, resolve, certificate, cookie};
    return write_frame(SUCCESS, 4, fields);
}

static bool load_library(void *library)
{
#define LOAD(name) \
    api.name = (__typeof__(api.name))dlsym(library, "openconnect_" #name); \
    if (!api.name) \
        return false;
    OPENCONNECT_API(LOAD)
#undef LOAD
    return api.init_ssl() == 0;
}

int main(int argc, char *argv[])
{
    // Authentication data can be present in memory during sign-in.
    const struct rlimit no_core = {0, 0};
    setrlimit(RLIMIT_CORE, &no_core);
    const char *error = "library";
    char *fields[5] = {NULL};
    bool success = false;
    bool cancelled = false;
    void *library = NULL;
    struct attempt attempt = {0};

    if (argc != 2 || argv[1][0] != '/')
        goto done;
    library = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
    if (!library || !load_library(library))
        goto done;

    error = "input";
    char tag;
    if (!read_exact(&tag, sizeof(tag)) || tag == CANCEL) {
        cancelled = true;
        goto done;
    }
    if (tag != START && tag != PASSWORD_ONLY)
        goto done;
    attempt.password_only = tag == PASSWORD_ONLY;
    for (size_t index = 0; index < sizeof(fields) / sizeof(*fields); ++index) {
        fields[index] = read_field();
        if (!fields[index])
            goto done;
    }
    attempt.url = fields[0];
    attempt.group = fields[1];
    attempt.pin = fields[2];
    attempt.username = fields[3];
    attempt.password = fields[4];
    if (!*attempt.url)
        goto done;

    error = "library";
    attempt.vpn = api.vpninfo_new(NULL, validate_certificate, NULL,
                                  process_form, discard_progress, &attempt);
    if (!attempt.vpn || api.set_protocol(attempt.vpn, "anyconnect") != 0)
        goto done;
    api.set_system_trust(attempt.vpn, !*attempt.pin);
    error = "input";
    if (api.parse_url(attempt.vpn, attempt.url) != 0)
        goto done;

    error = "gateway";
    int result = api.obtain_cookie(attempt.vpn);
    if (result == 0 && !attempt.error)
        success = report_authenticated(&attempt);
    if (result == OC_FORM_RESULT_CANCELLED)
        cancelled = true;
    if (attempt.error)
        error = attempt.error;

done:
    if (attempt.vpn) {
        api.clear_cookie(attempt.vpn);
        api.vpninfo_free(attempt.vpn);
    }
    for (size_t index = 0; index < sizeof(fields) / sizeof(*fields); ++index)
        clear_field(fields[index]);
    if (library)
        dlclose(library);
    if (success)
        return EXIT_SUCCESS;
    if (cancelled) {
        write_frame(CANCEL, 0, NULL);
        return EXIT_SUCCESS;
    }
    const char *failure[] = {error};
    write_frame(ERROR, 1, failure);
    return EXIT_FAILURE;
}
